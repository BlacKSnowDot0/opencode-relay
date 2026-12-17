// Workspace.ReadFileAsync is confined to the active workspace. Read arbitrary
// user-selected files locally, even when the routed workspace is remote.
// Only this constant is executable; all user data arrives separately on stdin.
const reader = String.raw`
const fs = require("node:fs")
const {resolve, join} = require("node:path")
const home = require("node:os").homedir()
try {
  const {path, cwd, limit} = JSON.parse(fs.readFileSync(0, "utf8"))
  const file = resolve(cwd || home, path === "~" ? home : /^~[\\/]/.test(path) ? join(home, path.slice(2)) : path)
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
  const stat = fs.fstatSync(fd)
  if (!stat.isFile()) throw Error("Expected a regular file")
  if (stat.size > limit) throw Error("File exceeds the " + limit + " byte limit")
  const data = Buffer.alloc(stat.size + 1)
  let n = 0
  while (n < data.length) {
    const count = fs.readSync(fd, data, n, data.length - n, null)
    if (!count) break
    n += count
  }
  fs.closeSync(fd)
  if (n !== stat.size) throw Error("File changed while reading; retry the import")
  const text = new TextDecoder("utf-8", {fatal:true}).decode(data.subarray(0,n))
  process.stdout.write(JSON.stringify({path:file, text}))
} catch (error) {
  process.stderr.write(error.message)
  process.exitCode = 1
}`

/** @param {WindowContext} ctx */
module.exports = function transfer(ctx, job) {
  const { Server, Process, Store, System } = ctx.services
  const pending = Store.Value("pending-v1", [])
  const history = Store.Value("history-v1", [])
  const limit = ctx.options.maxBytes ?? 10485760
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1) throw Error("Invalid maxBytes")

  function check() {
    if (job.cancelled && !job.sending) throw Error("Import cancelled")
  }

  async function request(server, path, body = undefined, directory = undefined) {
    check()
    const reply = await Server.RequestAsync(body ? "POST" : "GET", "/api/" + path, body, { server, directory, timeout: 90 })
    check()
    if (!reply.ok) {
      if (reply.json?._tag === "SessionNotFoundError" && reply.status === 404) return null
      throw Error(reply.json?.message || reply.error || `OpenCode request failed (${reply.status})`)
    }
    // Single-session and experimental transfer endpoints wrap the result;
    // session lists include a separate cursor and registries include location.
    return /^(experimental\/)?session\//.test(path) ? reply.json.data : reply.json
  }

  // Always use the local plugin for parsing, normalization and hashing.
  // The destination needs only OpenCode's built-in transfer endpoints.
  async function rpc(method, input) {
    for (let i = 0; ; i++) {
      check()
      const res = await Server.RequestAsync("POST", `/api/rpc/opencode-import/${method}`, { input }, { server: "local", timeout: 90 })
      check()
      if (res.json?.type === "rpc.unavailable" && i < 20) {
        await task.wait(0.25)
        continue
      }
      if (!res.ok) throw Error(res.json?.message || res.error || "Local import plugin unavailable")
      const output = res.json.output
      if (output.error) throw Error(output.error)
      return output.value
    }
  }

  async function registry(server, directory) {
    let previous, quiet = 0, confirm
    const start = System.Now()
    while (true) {
      const [location, agents, models, defaults, plugins] = await Promise.all(
        ["location", "agent", "model", "model/default", "plugin"].map(path => request(server, path, undefined, directory)),
      )
      const snapshot = {
        directory: location.directory, projectID: location.project.id, plugins: plugins.data.length,
        agents: agents.data.map(({ id, mode, hidden, model }) => ({ id, mode, hidden, model })),
        models: models.data.map(({ id, providerID, enabled, variants }) => ({ id, providerID, enabled, variants: variants.map(v => ({ id: v.id })) })),
        fallback: defaults.data && { providerID: defaults.data.providerID, id: defaults.data.id },
      }
      const stamp = JSON.stringify(snapshot)
      confirm ??= snapshot.plugins ? 150 : 600
      quiet = previous === stamp ? quiet + 150 : 0
      if (quiet >= (snapshot.plugins ? confirm : 600) || System.Now() - start >= 5000) return snapshot
      previous = stamp
      await task.wait(0.15)
    }
  }

  const sessionPath = id => `session/${Server.EncodeUri(id)}`
  const digest = async value => (await rpc("digest", { value })).hash
  async function exportSession(server, id) {
    const data = await request(server, `experimental/${sessionPath(id)}/export`)
    if (!data) throw Error(`Session ${id} not found`)
    return data
  }

  async function sourceText(source, cwd) {
    if (source.kind === "paste") return source.text
    if (source.kind === "file") {
      const res = await Process.RunAsync({
        program: "node", args: ["-e", reader], timeout: 30,
        stdin: JSON.stringify({ path: source.path, cwd, limit }),
      })
      if (!res.ok) throw Error(res.stderr || res.error || "File read failed. Check that Node.js 22+ is on PATH.")
      const file = JSON.parse(res.stdout)
      source.path = file.path
      return file.text
    }
    const { server, sessionID: id } = source
    for (let i = 0; i < 3; i++) {
      if ((await request(server, "session/active"))[id]) throw Error("The source session is still running.")
      const before = await request(server, sessionPath(id))
      const first = await exportSession(server, id)
      const second = await exportSession(server, id)
      const after = await request(server, sessionPath(id))
      if ((await request(server, "session/active"))[id]) throw Error("The source session started running.")
      if (await digest([before, first, second.info]) === await digest([first.info, second, after])) return JSON.stringify(second)
    }
    throw Error("The source changed during export. Try again when it is idle.")
  }

  function remove(store, entry) {
    store.Set(store.Get().filter(row => row.operationID !== entry.operationID))
  }

  async function reconcile(entry, notes) {
    const { serverID, sessionID } = entry
    const session = await request(serverID, sessionPath(sessionID))
    if (!session) return false
    const meta = session.metadata?.["opencode-import"]
    if (session.id !== sessionID || meta?.operationID !== entry.operationID || meta?.fingerprint !== entry.fingerprint)
      throw Error("Session identity conflicts with this import")
    const data = await exportSession(serverID, sessionID)
    if (await digest(data.messages.slice(0, entry.count)) !== entry.historyFingerprint)
      throw Error("The stored conversation differs from the imported history. Inspect it before continuing.")
    try {
      const { phase, historyFingerprint, fingerprint, created, ...recent } = entry
      history.Set([{ ...recent, importedAt: System.Now() }, ...history.Get().filter(r => r.operationID !== entry.operationID)].slice(0, 50))
    } catch { notes.push("Could not save the recent import.") }
    try { remove(pending, entry) } catch { notes.push("Could not clear the pending record.") }
    return true
  }

  async function run(server, directory, source, title, selection, review) {
    for (const key of new Set([server.key, source.server].filter(Boolean))) {
      const info = await request(key, "info")
      if (!/^v?(2\.\d+\.\d+|0\.0\.0-)/.test(info.version)) throw Error(`Unsupported OpenCode version: ${info.version}`)
    }
    const text = await sourceText(source, server.isLocal ? directory : undefined)
    const input = { text, path: source.path }
    const edits = await review(input, `${server.isLocal ? "Local" : "Remote"} · ${server.name || server.key} · ${directory}`)
    if (!edits) return
    const { data, pending: record, notes } = await rpc("prepare", {
      ...input, ...edits, title: edits.title || title, selection, registry: await registry(server.key, directory),
    })
    const entry = {
      ...record, serverID: server.key, serverLabel: server.name, phase: "sending",
      source: source.kind === "paste" ? { kind: "paste" } : source,
    }
    if (await request(server.key, sessionPath(entry.sessionID))) throw Error("Destination session already exists")
    pending.Set([entry, ...pending.Get()])
    job.sending = true
    let failure
    try {
      const session = await request(server.key, "experimental/session/import", { ...data, location: data.info.location })
      if (session?.id !== entry.sessionID) throw Error("Unexpected destination session ID")
    } catch (error) { failure = error }
    // A cancelled or timed-out POST may already have committed.
    if (!await reconcile(entry, notes)) throw failure || Error("Import could not be verified. Use /import recover.")
    return { entry, notes, model: data.info.model }
  }

  return { rpc, request, sessionPath, history, pending, remove, run, reconcile, check }
}
