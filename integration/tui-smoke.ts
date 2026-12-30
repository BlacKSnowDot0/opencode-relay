import { writeFile, mkdir, readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { startServer } from "./server"
import { META } from "../src/transfer"

const server = await startServer()
const plugin = process.env.OPENCODE_IMPORT_PACKAGE ?? resolve(".")
const artifacts = resolve(".test-artifacts")
await mkdir(artifacts, { recursive: true })
const optionsFile = join(server.directory, "terminal.json")
await writeFile(join(server.config, "cli.json"), JSON.stringify({
  $schema: "https://opencode.ai/v2/cli.json", plugins: [plugin],
  highlights: false, animations: false, theme: { mode: "dark" },
  attention: { notifications: false, sound: false }, tabs: { mode: "off" },
}))
await writeFile(optionsFile, JSON.stringify({ executable: server.executable, args: ["--server", server.url, server.project], cwd: server.project, env: server.env }))
const terminal = Bun.spawn(["node", "scripts/pty-runner.mjs", optionsFile], { stdin: "pipe", stdout: "pipe", stderr: "pipe" })
let output = "", exited = false
const reader = (async () => {
  let buffer = ""
  for await (const data of terminal.stdout) {
    buffer += new TextDecoder().decode(data)
    let newline
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const event = JSON.parse(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      if (event.type === "data") output += event.data
      if (event.type === "exit") exited = true
    }
  }
})()
const plain = () => output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
const showsSince = (offset: number, text: string) => output.slice(offset).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "").replace(/\s+/g, "").includes(text.replace(/\s+/g, ""))
// OpenCode draws styled titles and key hints without literal spaces in the
// output stream ("PasteJSONorMarkdown"), so compare with whitespace removed.
const shows = (text: string) => plain().replace(/\s+/g, "").includes(text.replace(/\s+/g, ""))
async function waitFor(check: () => boolean | Promise<boolean>, description: string, timeout = 30_000) {
  const deadline = Date.now() + timeout
  while (!await check()) {
    if (exited || terminal.exitCode !== null) throw new Error(`TUI exited during ${description}`)
    if (Date.now() > deadline) throw new Error(`Timed out: ${description}\n${plain().slice(-8000)}`)
    await Bun.sleep(100)
  }
}
async function send(write: string) { terminal.stdin.write(JSON.stringify({ write }) + "\n"); await terminal.stdin.flush() }
async function imported(title: string) {
  const page = await server.client.session.list()
  return page.data.find(s => s.title === title && s.metadata?.[META])
}
try {
  await waitFor(() => shows("Echo"), "home screen")
  await send(`/import "${resolve("examples/conversation.transcript.json")}"\r`)
  await waitFor(async () => Boolean(await imported("Debugging the cache")), "file import via slash command")
  const fileImport = (await imported("Debugging the cache"))!
  if (fileImport.model?.providerID !== "fixture") throw new Error(`Import selected ${JSON.stringify(fileImport.model)} instead of the fixture model`)
  if (server.requests.length) throw new Error("Import unexpectedly generated a model request")
  await waitFor(() => shows("Let's inspect the update handler next"), "imported history display")
  await send("/import paste\r")
  await waitFor(() => shows("Paste JSON or Markdown"), "paste dialog")
  const pasted = '# Pasted conversation\n\n## User\nMultiline pasted text.\n\n## Assistant\nReady for continuation.\n'
  await send(`\x1b[200~${pasted}\x1b[201~`)
  await Bun.sleep(100)
  const pastedAt = output.length
  await send("\r")
  await waitFor(async () => Boolean(await imported("Pasted conversation")), "multiline paste import")
  // The plugin records an import before it opens the new session, so the pasted
  // conversation rendered as chat history also proves its history entry exists.
  await waitFor(() => showsSince(pastedAt, "Ready for continuation."), "pasted session opened")
  const session = (await imported("Pasted conversation"))!
  const transfer = await server.client.experimental.session.export({ sessionID: session.id })
  if (transfer.messages.length !== 2) throw new Error("Pasted transcript lost turns")
  if (server.requests.length) throw new Error("Paste import unexpectedly generated a model request")
  const fileImports = async () => (await server.client.session.list()).data.filter(s => s.title === "Debugging the cache" && s.metadata?.[META]).length
  // Ctrl+R repeats the file import only if entries are listed newest first:
  // the pasted import is selected first, the file import is next.
  const listed = output.length
  await send("/import history\r")
  await waitFor(() => showsSince(listed, "Recent imports") && showsSince(listed, "Debugging the cache") && showsSince(listed, "Pasted conversation"), "history picker lists both imports")
  const repeated = output.length
  await send("\x1b[B")
  await send("\x12")
  await waitFor(async () => await fileImports() === 2, "Ctrl+R repeats the file import")
  await waitFor(() => showsSince(repeated, "Let's inspect the update handler next"), "repeated import opened")
  // Ctrl+D removes the selected entry and closes the picker. Three cycles prove
  // that exactly three imports were recorded (file, paste, repeated file).
  for (let remaining = 2; remaining >= 0; remaining--) {
    const before = output.length
    await send("/import history\r")
    await waitFor(() => showsSince(before, "Recent imports"), `history picker with ${remaining + 1} entries`)
    await send("\x04")
    await Bun.sleep(1000)
  }
  const empty = output.length
  await send("/import history\r")
  await waitFor(() => showsSince(empty, "No import history"), "history empties")
  if (await fileImports() !== 2) throw new Error("Removing history entries deleted imported sessions")
  // Editing the open session saves it under the same ID and returns to it.
  const sessionIDs = async () => (await server.client.session.list()).data.map(s => s.id).sort()
  const editable = (await server.client.session.list()).data.filter(s => s.title === "Debugging the cache").sort((a, b) => b.time.created - a.time.created)[0]!
  const child = await server.client.session.create({ location: { directory: server.project }, parentID: editable.id, title: "Subagent" } as never)
  const listedBefore = await sessionIDs()
  const step = async (keys: string, text: string) => {
    const from = output.length
    await send(keys)
    await waitFor(() => showsSince(from, text), text)
    await Bun.sleep(300)
  }
  // The space closes the completion list, where Enter would only complete the name.
  await send("/import-edit ")
  await Bun.sleep(300)
  await step("\r", "Rename session")
  await step("\x1b[B\x1b[B\r", "Edit text")
  await step("\r", "Edit user message")
  await step(" Edited in place.\r", "Save changes")
  const savedAt = output.length
  await send("\r")
  const firstText = async (sessionID: string) => {
    try { return ((await server.client.experimental.session.export({ sessionID })).messages[0] as { text?: string }).text ?? "" } catch { return "" }
  }
  await waitFor(async () => (await firstText(editable.id)).endsWith(" Edited in place."), "edit saved in place")
  await waitFor(() => showsSince(savedAt, "Edited in place.") && showsSince(savedAt, "Let's inspect the update handler next"), "edited session shown again")
  await waitFor(async () => JSON.stringify(await sessionIDs()) === JSON.stringify(listedBefore), "same sessions after the edit")
  if ((await server.client.session.get({ sessionID: child.id })).parentID !== editable.id) throw new Error("Editing in place lost the subagent session")
  if (server.requests.length) throw new Error("Editing in place unexpectedly generated a model request")
  // The view has to be usable afterwards, not only drawn.
  const continuedAt = output.length
  await Bun.sleep(500)
  await send("Continue from the edit.\r")
  await waitFor(() => server.requests.some(r => JSON.stringify(r).includes("Continue from the edit.") && JSON.stringify(r).includes("Edited in place.")), "edited history sent to the model")
  await waitFor(() => showsSince(continuedAt, "Fixture response"), "reply shown in the edited session")
  await server.client.experimental.session.wait({ sessionID: editable.id })
  await Bun.sleep(500)
  await send("/undo")
  await Bun.sleep(1000)
  await send("\r")
  await waitFor(async () => Boolean((await server.client.session.get({ sessionID: editable.id })).revert), "/undo after an edit")
  console.log("TUI smoke passed: plugin loaded, file imported from home, history displayed, multiline paste imported from a session, import history reopened/repeated/removed, zero generation requests, open session edited in place, continued and undone.")
} finally {
  await writeFile(join(artifacts, "tui-smoke.txt"), plain())
  terminal.stdin.write(JSON.stringify({ kill: true }) + "\n")
  await terminal.stdin.flush()
  await Promise.race([terminal.exited, Bun.sleep(5000)])
  if (terminal.exitCode === null) terminal.kill()
  await reader
  const stderr = await new Response(terminal.stderr).text()
  if (stderr) await writeFile(join(artifacts, "tui-smoke-stderr.txt"), stderr)
  await server.stop()
  for (const name of ["opencode.log", "cli.log", "server.log"]) {
    try { await writeFile(join(artifacts, name), await readFile(join(server.directory, "data", "opencode", "log", name))) } catch { /* log not present */ }
  }
  await server.remove()
}
