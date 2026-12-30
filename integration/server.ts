import { mkdtemp, mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { OpenCode } from "@opencode/client"

// `bun run` prepends ancestor node_modules/.bin directories, which can
// silently shadow the installed CLI with an unrelated older SDK fixture.
const path = (process.env.PATH ?? "").split(delimiter).filter(p => !/[\\/]node_modules[\\/]\.bin[\\/]?$/i.test(p)).join(delimiter)
const executable = process.env.OPENCODE_IMPORT_CLI || Bun.which("opencode", { PATH: path }) || Bun.which("opencode")

export interface Fixture {
  /** Reply text for a chat request, streamed word by word. Defaults to an instant "Fixture response". */
  reply?: (body: Record<string, unknown>) => string
  model?: string
  project?: string
}

export async function startServer(root?: string, extraPlugins: string[] = [], fixture: Fixture = {}) {
  const base = process.env.OPENCODE_TEST_TMP ?? join(tmpdir(), "opencode")
  await mkdir(base, { recursive: true })
  const directory = root ?? await mkdtemp(join(base, "import-test-"))
  const project = join(directory, fixture.project ?? "project")
  await mkdir(project, { recursive: true })
  const config = join(directory, "config", "opencode")
  await mkdir(config, { recursive: true })
  const requests: Array<Record<string, unknown>> = []
  const provider = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(request) {
      const body = await request.json() as Record<string, unknown>
      requests.push(body)
      if (!body.stream) return Response.json({ id: "chatcmpl_fixture", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Fixture response" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })
      if (fixture.reply) {
        const words = fixture.reply(body).split(/(?<=\s)/)
        const event = (choice: object, rest = {}) => `data: ${JSON.stringify({ id: "chatcmpl_fixture", object: "chat.completion.chunk", model: "echo", choices: [{ index: 0, finish_reason: null, ...choice }], ...rest })}\n\n`
        return new Response(async function* () {
          await Bun.sleep(450)
          for (const content of words) { yield event({ delta: { role: "assistant", content } }); await Bun.sleep(38) }
          yield event({ delta: {}, finish_reason: "stop" }, { usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })
          yield "data: [DONE]\n\n"
        } as never, { headers: { "content-type": "text/event-stream" } })
      }
      const chunks = [
        { id: "chatcmpl_fixture", object: "chat.completion.chunk", model: "echo", choices: [{ index: 0, delta: { role: "assistant", content: "Fixture response" }, finish_reason: null }] },
        { id: "chatcmpl_fixture", object: "chat.completion.chunk", model: "echo", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
      ]
      return new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
    },
  })
  await writeFile(join(config, "opencode.json"), JSON.stringify({
    model: "fixture/echo", snapshots: false, compaction: { auto: false },
    agents: { build: { mode: "primary", system: "You are a test fixture. Reply briefly.", description: "Integration fixture" } },
    plugins: ["*", "-opencode.provider.*", ...extraPlugins],
    providers: { fixture: { name: fixture.model ? "local" : "Integration fixture", env: ["FIXTURE_API_KEY"], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${provider.port}/v1` }, models: { echo: { name: fixture.model ?? "Echo", limit: { context: 128000, output: 4096 } } } } },
  }))
  const socket = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() })
  const port = socket.port!
  socket.stop(true)
  const env: Record<string, string> = {}
  for (const key of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "COMSPEC", "PATHEXT", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA"]) {
    if (process.env[key]) env[key] = process.env[key]!
  }
  Object.assign(env, {
    HOME: directory, USERPROFILE: directory,
    XDG_CONFIG_HOME: join(directory, "config"),
    XDG_DATA_HOME: join(directory, "data"),
    XDG_STATE_HOME: join(directory, "state"),
    XDG_CACHE_HOME: join(directory, "cache"),
    OPENCODE_CONFIG_DIR: config,
    OPENCODE_DB: join(directory, "test.db"),
    OPENCODE_PASSWORD: "import-integration-test",
    FIXTURE_API_KEY: "local-fixture-only",
  })
  if (!executable) { provider.stop(true); throw Error("Set OPENCODE_IMPORT_CLI to the OpenCode executable") }
  const child = Bun.spawn([executable, "serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: project, env, stdout: "pipe", stderr: "pipe",
  })
  let logs = ""
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) logs += new TextDecoder().decode(chunk)
  }
  void collect(child.stdout)
  void collect(child.stderr)
  const url = `http://127.0.0.1:${port}`
  const headers = { authorization: `Basic ${Buffer.from("opencode:import-integration-test").toString("base64")}` }
  const client = OpenCode.make({ baseUrl: url, headers })
  try {
    const deadline = Date.now() + 60_000
    while (true) {
      if (child.exitCode !== null) throw new Error(`Server exited: ${logs}`)
      try {
        const info = await client.server.info({ signal: AbortSignal.timeout(1000) })
        console.log(`Integration fixture: OpenCode ${info.version} (${executable})`)
        break
      } catch {
        if (Date.now() > deadline) throw new Error(`Server startup timed out: ${logs}`)
        await Bun.sleep(100)
      }
    }
  } catch (error) { child.kill(); await child.exited; provider.stop(true); throw error }
  return {
    executable, client, url, headers, directory, project, config, env, requests,
    logs: () => logs,
    async stop() {
      if (child.exitCode === null) {
        if (process.platform === "win32") await Bun.spawn(["taskkill", "/PID", String(child.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" }).exited
        else child.kill()
        await child.exited
      }
      provider.stop(true)
    },
    async remove() {
      // Use Node for cleanup: Bun's Windows rm currently fails on these short paths.
      const cleanup = Bun.spawn(["node", "-e", "require('node:fs').rmSync(process.argv[1], {recursive:true,force:true,maxRetries:10,retryDelay:300})", directory], { stdout: "ignore", stderr: "pipe" })
      if (await cleanup.exited !== 0) console.error(`Test directory retained: ${directory}: ${await new Response(cleanup.stderr).text()}`)
    },
  }
}
