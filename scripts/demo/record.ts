// Records the README demo: the real OpenCode TUI and Relay, driven by keystrokes.
// Replies are scripted, but depend only on the session history OpenCode sends.
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { spawn } from "node:child_process"
import { startServer } from "../../integration/server"
import { OpenCodeAdapter } from "../../src/opencode-adapter"
import { parseTranscript } from "../../src/formats/transcript"
import { prepareImport } from "../../src/transfer"

const out = resolve(process.argv[2] ?? "recording.json")
const cols = 84, rows = 27
const example = parseTranscript(await Bun.file("examples/stuck-on-mysql.json").json())
const question = example.messages[4]!.content, stuck = example.messages[7]!.content
const fixed = "Here's the Postgres upsert:\n\n```sql\nINSERT INTO users (email, name)\nVALUES ($1, $2)\nON CONFLICT (email) DO UPDATE\n  SET name = EXCLUDED.name;\n```"

const server = await startServer(undefined, [], {
  project: "acme-api", model: "Demo model",
  reply: body => JSON.stringify(body.messages).includes("uses MySQL") ? stuck : fixed,
})
const adapter = new OpenCodeAdapter(server.client)
await adapter.checkVersion()
const session = await adapter.commit(prepareImport(
  { format: "transcript", data: { ...example, messages: example.messages.slice(0, 6) } },
  await adapter.destination({ directory: server.project }, {}),
))

await writeFile(join(server.config, "cli.json"), JSON.stringify({
  $schema: "https://opencode.ai/v2/cli.json", plugins: [process.env.OPENCODE_IMPORT_PACKAGE ?? resolve(".")],
  highlights: true, animations: true, theme: { mode: "dark" }, attention: { notifications: false, sound: false }, tabs: { mode: "off" },
}))
const options = join(server.directory, "terminal.json")
await writeFile(options, JSON.stringify({ executable: server.executable, args: ["--server", server.url, "--session", session.id, server.project], cwd: server.project, env: server.env, cols, rows }))
const terminal = spawn("node", ["scripts/pty-runner.mjs", options], { stdio: ["pipe", "pipe", "inherit"] })
const start = performance.now()
const now = () => Math.round(performance.now() - start)
const chunks: Array<{ t: number; data: string }> = [], marks: Record<string, number> = {}
let buffer = ""
terminal.stdout.on("data", data => {
  buffer += data
  let end
  while ((end = buffer.indexOf("\n")) >= 0) {
    const event = JSON.parse(buffer.slice(0, end))
    buffer = buffer.slice(end + 1)
    if (event.type === "data") chunks.push({ t: now(), data: event.data })
  }
})
const mark = (name: string) => { marks[name] = now(); console.log(String(marks[name]).padStart(6), name) }
const text = (from: number) => chunks.slice(from).map(c => c.data).join("").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\s+/g, "")
const press = (write: string) => { terminal.stdin.write(JSON.stringify({ write }) + "\n") }
const pause = (ms: number) => Bun.sleep(ms)
async function shown(value: string, from: number, timeout = 15_000) {
  const wanted = value.replace(/\s+/g, ""), deadline = Date.now() + timeout
  while (!text(from).includes(wanted)) {
    if (Date.now() > deadline) throw Error(`Not shown: ${value}\n${text(from).slice(-1500)}`)
    await pause(30)
  }
}
async function type(value: string, gap = 34) { for (const char of value) { press(char); await pause(gap + (char === " " ? 18 : 0)) } }
async function enter(expected: string, settle = 260) { const from = chunks.length; press("\r"); await shown(expected, from); await pause(settle) }
const idle = () => server.client.experimental.session.wait({ sessionID: session.id })

try {
  await shown("Limit login attempts", 0, 30_000)
  await pause(1500)
  mark("argue")
  await type("We use Postgres.")
  await pause(300)
  await enter("absolutely right"); mark("reply1")
  await pause(400); await idle(); await pause(900)
  mark("again")
  await type("THAT IS STILL MYSQL", 45)
  await pause(350)
  await enter("absolutely right"); mark("reply2")
  await pause(400); await idle(); await pause(1600)

  mark("open")
  await type("/import-edit ", 55)
  await pause(350)
  await enter("Rename session"); mark("list")
  await pause(900)
  for (let i = 0; i < 3; i++) { press("\x1b[B"); await pause(230) }
  await pause(500); mark("found")
  await enter("Edit text", 500)
  await enter("Edit assistant message", 700); mark("edit")
  for (let i = 0; i < "MySQL.".length; i++) { press("\x7f"); await pause(75) }
  await pause(200)
  await type("Postgres.", 75); await pause(700)
  await enter("Save changes", 700); mark("edited")
  for (const row of [5, 6, 7, 8, 9, 10]) {
    await type(String(row), 40); await pause(160)
    await enter("Remove from session", 120)
    await type("Remove", 30); await pause(140)
    await enter("Save changes", 250)
  }
  mark("removed")
  await pause(900)
  const from = chunks.length
  press("\r"); mark("save")
  for (let i = 0; ; i++) {
    const saved = JSON.stringify(await server.client.experimental.session.export({ sessionID: session.id }).catch(() => ""))
    if (saved.includes("uses Postgres") && !saved.includes("STILL MYSQL")) break
    if (i > 200) throw Error(`Not saved: ${text(from).slice(-1500)}`)
    await pause(50)
  }
  await shown("Limit login attempts", from); mark("saved")
  await pause(2500)

  mark("ask")
  await type(question, 30)
  await pause(300)
  await enter("Postgres upsert"); mark("answer")
  await pause(300); await idle(); await pause(3500)
  mark("end")
  const sessions = (await server.client.session.list()).data
  if (sessions.length !== 1 || sessions[0]!.id !== session.id) throw Error("The edit did not stay in one session")
} finally {
  await writeFile(out, JSON.stringify({ cols, rows, marks, chunks }))
  press("\x03"); terminal.kill()
  await server.stop(); await server.remove()
}
process.exit(0)
