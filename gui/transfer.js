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

/** @typedef {{ providerID: string, id: string, variant?: string }} ModelRef */
/** @typedef {{ cancelled: boolean, sending: boolean, editing?: boolean }} Job `sending`: a write started, so the job can no longer stop halfway. */
/** @typedef {{ kind: string, path?: string, sessionID?: string, server?: string, text?: string }} Source */
/** @typedef {{ operationID: string, sessionID: string, title: string, destination: string, count: number, serverID: string, serverLabel?: string, format?: string, source?: Source, importedAt?: number }} Entry */
/** @typedef {Entry & { fingerprint: string, historyFingerprint: string, created: number, phase?: string }} Pending */
/** @typedef {{ id: string, projectID: string, location: { directory: string }, title?: string, parentID?: string, agent?: string, model?: ModelRef, outcome?: string, metadata?: object, permissions?: object[], time: Record<string, number | undefined>, revert?: { messageID: string, files?: object[] } }} Info */
/** @typedef {{ info: Info, messages: { id: string }[] }} SessionData */
/** @typedef {Error & { tag?: string, status?: number }} Failure `status` is 0 or absent when the server did not answer. */
/** @typedef {{ instructions?: { key: string, value: unknown }[], bell?: unknown, deviceBells?: { deviceID: string, bell: unknown }[] }} Extras What a deleted session loses that its export leaves out. */
/** @typedef {{ sessions: SessionData[], extras: Record<string, Extras> }} Family A session, then its descendants, parents first. */
/** @typedef {{ id: string, path: string, sessionID: string, title: string, serverID: string, serverLabel?: string, created: number, done: boolean }} Backup */
/** @typedef {{ text: string, path?: string, choice?: number }} Input */
/** @typedef {{ agent?: string, model?: ModelRef, inferred: boolean }} Selection */
/** @typedef {(input: Input, destination: string) => Promise<import("./review").Edits | null | undefined>} Review */

const changed = "The session changed while you were editing it, so nothing was saved. Open it for editing again."
const supported = /^v?(?:2\.(?:[7-9]|[1-9]\d+)\.\d+|0\.0\.0-)/

/** @param {unknown} error */
const message = error => error instanceof Error ? error.message : String(error)

/**
 * @param {WindowContext} ctx
 * @param {Job} job
 */
module.exports = function transfer(ctx, job) {
  const { Server, Servers, Process, Store, System } = ctx.services
  const pending = Store.Value("pending-v1", /** @type {Pending[]} */ ([]))
  const history = Store.Value("history-v1", /** @type {Entry[]} */ ([]))
  const limit = ctx.options.maxBytes ?? 10485760
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1) throw Error("Invalid maxBytes")

  function check() {
    if (job.cancelled && !job.sending) throw Error(job.editing ? "Edit cancelled" : "Import cancelled")
  }

  /**
   * @param {string} server
   * @param {string} path
   * @param {unknown} [body]
   * @param {{ directory?: string, method?: HttpMethod, page?: boolean }} [options]
   */
  async function request(server, path, body, { directory, method = body ? "POST" : "GET", page = false } = {}) {
    for (let retry = 1; ; retry++) {
      check()
      const reply = await Server.RequestAsync(method, "/api/" + path, body, { server, directory, timeout: method === "GET" ? 90 : 300 })
      check()
      // Once an edit deletes a session, one dropped read must not leave it half done.
      if (reply.status === 0 && method === "GET" && job.editing && job.sending && retry < 5) {
        await task.wait(retry / 2)
        continue
      }
      if (!reply.ok) {
        if (reply.json?._tag === "SessionNotFoundError" && reply.status === 404) return null
        throw Object.assign(Error(reply.json?.message || reply.error || `OpenCode request failed (${reply.status})`), { tag: reply.json?._tag, status: reply.status })
      }
      // Single-session and experimental transfer endpoints wrap the result;
      // session lists include a separate cursor and registries include location.
      return !page && /^(experimental\/)?session\//.test(path) ? reply.json?.data : reply.json
    }
  }

  // Always use the local plugin for parsing, normalization and hashing.
  // The destination needs only OpenCode's built-in transfer endpoints.
  /**
   * @param {string} method
   * @param {object} input
   */
  async function rpc(method, input) {
    for (let i = 0; ; i++) {
      check()
      const res = await Server.RequestAsync("POST", `/api/rpc/opencode-import/${method}`, { input }, { server: "local", timeout: 90 })
      // A backup's ID has to get through, or a cancelled edit could not clear it.
      if (method !== "backup-write") check()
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

  /** @param {string} server */
  async function checkVersion(server) {
    const { version } = await request(server, "info")
    const name = Servers.List().find(s => s.key === server)?.name || server
    if (!supported.test(version)) throw Error(`Relay needs OpenCode 2.7.0 or a later 2.x release, but ${name} runs ${version}. Update OpenCode there and try again.`)
  }

  /**
   * @param {string} server
   * @param {string} directory
   */
  async function registry(server, directory) {
    /** @type {string | undefined} */
    let previous
    /** @type {number | undefined} */
    let confirm
    let quiet = 0
    const start = System.Now()
    while (true) {
      const [location, agents, models, defaults, plugins] = await Promise.all(
        ["location", "agent", "model", "model/default", "plugin"].map(path => request(server, path, undefined, { directory })),
      )
      const snapshot = {
        directory: location.directory, projectID: location.project.id, plugins: plugins.data.length,
        agents: agents.data.map((/** @type {{ id: string, mode: string, hidden?: boolean, model?: ModelRef }} */ { id, mode, hidden, model }) => ({ id, mode, hidden, model })),
        models: models.data.map((/** @type {{ id: string, providerID: string, enabled: boolean, variants: { id: string }[] }} */ { id, providerID, enabled, variants }) =>
          ({ id, providerID, enabled, variants: variants.map(v => ({ id: v.id })) })),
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

  /** @param {string} id */
  const sessionPath = id => `session/${Server.EncodeUri(id)}`
  /** @param {unknown} value @returns {Promise<string>} */
  const digest = async value => (await rpc("digest", { value })).hash
  /** @param {string} server @param {string} id @returns {Promise<SessionData | null>} */
  const find = (server, id) => request(server, `experimental/${sessionPath(id)}/export`)

  /**
   * @param {string} server
   * @param {string} id
   */
  async function exportSession(server, id) {
    const data = await find(server, id)
    if (!data) throw Error(`Session ${id} not found`)
    return data
  }

  /**
   * @param {Source} source
   * @param {string} [cwd]
   * @returns {Promise<string>}
   */
  async function sourceText(source, cwd) {
    if (source.kind === "paste") return source.text ?? ""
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
    const { server = "local", sessionID: id = "" } = source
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

  /**
   * @param {StoreValue<Pending[]> | StoreValue<Entry[]>} store
   * @param {Entry} entry
   */
  function remove(store, entry) {
    const rows = /** @type {StoreValue<Entry[]>} */ (store)
    rows.Set(rows.Get().filter(row => row.operationID !== entry.operationID))
  }

  /**
   * @param {Pending} entry
   * @param {string[]} notes
   */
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

  /**
   * @param {ServerInfo} server
   * @param {string} directory
   * @param {Source} source
   * @param {string | undefined} title
   * @param {Selection} selection
   * @param {Review} review
   */
  async function run(server, directory, source, title, selection, review) {
    for (const key of new Set([server.key, source.server ?? server.key])) await checkVersion(key)
    const text = await sourceText(source, server.isLocal ? directory : undefined)
    /** @type {Input} */
    const input = { text, path: source.path }
    const edits = await review(input, `${place(server)} · ${directory}`)
    if (!edits) return
    /** @type {{ data: SessionData, pending: Omit<Pending, "serverID">, notes: string[] }} */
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

  /** @param {ServerInfo} server */
  const place = server => `${server.isLocal ? "Local" : "Remote"} · ${server.name || server.key}`

  // OpenCode has no endpoint to change a message. Saving an edit under the same
  // ID deletes the session, and its subagent sessions with it, and imports them
  // again. The rules here match src/in-place.ts, which does this for the TUI.

  /** @param {ModelRef} [model] */
  const named = model => model && { ...model, variant: model.variant ?? "default" }
  /** @param {object} [value] */
  const filled = value => value && Object.keys(value).length ? value : undefined
  /** @param {SessionData} data What must match after an import. `updated` becomes the import time and looking at a session sets `viewed`. */
  const content = ({ info: { revert, ...info }, messages }) => {
    const { created, archived, idle, busy } = info.time
    return digest({ info: {
      ...info, model: named(info.model), metadata: filled(info.metadata), permissions: filled(info.permissions), outcome: idle ? info.outcome : undefined,
      time: { created, archived, idle, busy: idle && busy ? Math.min(idle, busy) : undefined },
    }, messages })
  }
  /** @param {SessionData} data What an edit is based on. The title, times and usage can still move after the last turn. */
  const basis = ({ info, messages }) =>
    digest([info.parentID ?? null, info.location, info.agent ?? null, named(info.model) ?? null, info.revert ?? null, filled(info.metadata) ?? null, filled(info.permissions) ?? null, messages])
  /** @param {SessionData[]} sessions */
  const stamp = async sessions => JSON.stringify(await Promise.all(sessions.map(async data => [data.info.id, data.info.revert, await content(data)])))

  /**
   * A session and its descendants, parents first: everything its deletion takes.
   * @param {string} server
   * @param {string} id
   */
  async function family(server, id) {
    /** @type {SessionData[]} */
    const sessions = []
    const ids = [id]
    for (const next of ids) {
      sessions.push(await exportSession(server, next))
      let query = `parentID=${Server.EncodeUri(next)}`
      while (query) {
        const { data, cursor } = await request(server, `session?limit=100&${query}`)
        for (const child of data) if (!ids.includes(child.id)) ids.push(child.id)
        // The last page has a cursor too.
        query = data.length === 100 && cursor.next ? `cursor=${Server.EncodeUri(cursor.next)}` : ""
      }
    }
    const active = await request(server, "session/active")
    if (ids.some(id => active[id])) throw Error("The session or one of its subagents is still running. Edit it when it is idle.")
    return sessions
  }

  /**
   * @param {string} server
   * @param {string} id
   */
  async function snapshot(server, id) {
    let last = await family(server, id)
    for (let i = 0; i < 3; i++) {
      const next = await family(server, id)
      if (await stamp(last) === await stamp(next)) return next
      last = next
    }
    throw Error("The session keeps changing. Edit it when it is idle.")
  }

  /**
   * Import resolves a session's project from its directory again.
   * @param {string} server
   * @param {SessionData[]} sessions
   */
  async function projects(server, sessions) {
    for (const directory of new Set(sessions.map(({ info }) => info.location.directory))) {
      const { project } = await request(server, "location", undefined, { directory })
      if (sessions.some(({ info }) => info.location.directory === directory && info.projectID !== project.id))
        throw Error(`${directory} no longer belongs to the session's project, so the session could not be written back. Nothing was changed.`)
    }
  }

  /**
   * Refuse when deletion would lose something, and collect what an export leaves out.
   * @param {string} server
   * @param {SessionData[]} sessions
   */
  async function inspect(server, sessions) {
    const root = sessions[0].info
    /** @param {string} reason */
    const refuse = reason => Error(`${reason} Nothing was changed. To edit a copy instead, run /import session ${root.id}.`)
    await projects(server, sessions)
    if (root.parentID && !await request(server, sessionPath(root.parentID))) throw refuse("This session's parent no longer exists, and OpenCode needs it to save the session.")
    if (await request(server, `experimental/${sessionPath(root.id)}/side/metadata`)) throw refuse("This is a /btw side thread, which OpenCode can only save as a regular session.")
    const { data: jobs } = await request(server, `experimental/job?sessionID=${Server.EncodeUri(root.id)}&descendants=true`)
    if (jobs.some((/** @type {{ status: string }} */ job) => job.status !== "cancelled")) throw refuse("This session has background jobs that would be stopped or lose their result.")
    const { data: push } = await request(server, "experimental/push").catch(() => { check(); return { data: { devices: [], sessions: {} } } })
    /** @type {Record<string, Extras>} */
    const extras = {}
    for (const { info, messages } of sessions) {
      const whose = info.id === root.id ? "This session" : `Its subagent session "${info.title || info.id}"`
      const path = sessionPath(info.id)
      const [sides, inbox, permissions, forms, terminals, instructions] = await Promise.all([
        `experimental/${path}/side`, `${path}/inbox`, `${path}/permission`, `${path}/form`, `experimental/${path}/terminal`, `experimental/${path}/instructions/entries`,
      ].map(path => request(server, path).catch(error => { if (error.status === 503 && path.endsWith("/terminal")) return []; throw error })))
      if (sides.length) throw refuse(`${whose} has /btw side threads, which OpenCode would delete.`)
      if (inbox.length) throw refuse(`${whose} has queued messages that would be lost.`)
      if (permissions.length || forms.length) throw refuse(`${whose} is waiting for an answer.`)
      if (terminals.some((/** @type {{ status: string }} */ terminal) => terminal.status === "running")) throw refuse(`${whose} has an open terminal that would be closed.`)
      if (info.revert?.files?.length) throw refuse(`${whose} has an undo that also changed files, and OpenCode could not redo those changes afterwards. Redo it or send a message first.`)
      const exported = new Set(messages.map(m => m.id))
      let query = "limit=100"
      while (query) {
        const { data, cursor } = await request(server, `${path}/message?${query}`, undefined, { page: true })
        if (data.some((/** @type {{ id: string, type: string, content: { type: string, text: string }[] }} */ m) =>
          !exported.has(m.id) && (m.type !== "assistant" || m.content.some(part => part.type === "tool" || part.text.trim()))))
          throw refuse(`${whose} contains a reply or command that never finished, for example after a crash. OpenCode leaves it out of exports, so it would be lost.`)
        query = data.length === 100 && cursor.next ? `limit=100&cursor=${Server.EncodeUri(cursor.next)}` : ""
      }
      const bell = push.sessions[info.id]
      const deviceBells = push.devices.flatMap((/** @type {{ id: string, sessions: Record<string, unknown> }} */ d) => d.sessions[info.id] ? [{ deviceID: d.id, bell: d.sessions[info.id] }] : [])
      if (instructions.length || bell || deviceBells.length) extras[info.id] = { instructions, bell, deviceBells }
    }
    return extras
  }

  /**
   * Import whichever sessions are missing, then what an import leaves out.
   * @param {string} server
   * @param {Family} value
   * @param {string[]} notes
   */
  async function complete(server, { sessions, extras }, notes) {
    let added = 0
    for (const [index, data] of sessions.entries()) {
      const { id, location, revert } = data.info
      let live = await find(server, id)
      const placed = !live
      for (let attempt = 1; !live; attempt++) {
        /** @type {Failure | undefined} */
        let failure
        try { await request(server, "experimental/session/import", { ...data, location }) } catch (error) { failure = /** @type {Failure} */ (error) }
        // A lost response may still have committed.
        live = await find(server, id)
        if (!live && (failure?.status || attempt === 4)) throw failure || Error(`Session ${id} could not be saved`)
      }
      if (placed) {
        const size = data.messages.length
        const continued = live.messages.length > size && await digest(live.messages.slice(0, size)) === await digest(data.messages)
        if (!continued && await content(live) !== await content(data)) throw Error(`Session ${id} was not stored as it was sent`)
        added++
      } else if (index) continue
      // Import drops a staged undo, and its tail would become active history. A
      // session that was already there only needs it if the edit stopped right here.
      if (revert && !live.info.revert && (placed || (live.messages.at(-1)?.id === data.messages.at(-1)?.id
        && live.messages.some(m => m.id === revert.messageID) && await digest(live.messages) !== await digest(data.messages))))
        await request(server, `${sessionPath(id)}/revert/stage`, { messageID: revert.messageID, files: false })
      const { instructions = [], bell, deviceBells = [] } = extras[id] ?? {}
      if (instructions.length) {
        /** @type {{ key: string }[]} */
        const present = await request(server, `experimental/${sessionPath(id)}/instructions/entries`)
        for (const { key, value } of instructions) {
          if (!present.some(entry => entry.key === key)) await request(server, `experimental/${sessionPath(id)}/instructions/entries/${Server.EncodeUri(key)}`, { value }, { method: "PUT" })
        }
      }
      try {
        if (bell) await request(server, `experimental/push/${sessionPath(id)}`, bell, { method: "PUT" })
        for (const { deviceID, bell } of deviceBells) await request(server, `experimental/push/device/${Server.EncodeUri(deviceID)}/${sessionPath(id)}`, bell, { method: "PUT" })
      } catch { notes.push("The session's phone notification setting could not be restored.") }
    }
    return added
  }

  /**
   * Delete each session itself: a lost response can leave descendants behind.
   * @param {string} server
   * @param {SessionData[]} sessions
   */
  async function erase(server, sessions) {
    for (const { info: { id } } of sessions) {
      /** @type {Failure | undefined} */
      let failure
      for (let attempt = 0; await request(server, sessionPath(id)); attempt++) {
        if (attempt === 4 || failure?.status) throw failure || Error("OpenCode did not replace the session.")
        if (attempt) await task.wait(attempt / 2)
        try { await request(server, sessionPath(id), undefined, { method: "DELETE" }) } catch (error) { failure = /** @type {Failure} */ (error) }
      }
    }
  }

  // The TUI records the server by address, so only the session ID can be compared.
  /** @param {string} id @param {string} [source] */
  async function ready(id, source) {
    if ((await unfinished()).some(b => b.sessionID === id && b.id !== source)) throw Error("An earlier edit of this session did not finish. Run /import recover first.")
  }

  /**
   * Replace stored sessions with a new version under the same IDs.
   * @param {ServerInfo} server
   * @param {Family} current
   * @param {Family} next
   * @param {string} [source] The unfinished backup that `next` comes from.
   */
  async function swap({ key, name }, current, next, source) {
    const [original] = current.sessions, [edited] = next.sessions
    const { id } = original.info
    await ready(id, source)
    /** @type {{ id: string, path: string }} */
    const backup = await rpc("backup-write", { ...current, serverID: key, serverLabel: name })
    try {
      // The server validates a transfer before it reports the ID as taken, so
      // this proves both versions can be imported without changing anything.
      for (const data of new Set([...current.sessions, ...next.sessions])) {
        if (!current.sessions.some(({ info }) => info.id === data.info.id)) continue
        try { await request(key, "experimental/session/import", { ...data, location: data.info.location }) }
        catch (error) { if (/** @type {Failure} */ (error).tag === "ConflictError") continue; throw error }
        await erase(key, [data])
        throw Error("The session was deleted while it was being edited.")
      }
      const live = await family(key, id)
      for (const { info } of live) if ((await request(key, `${sessionPath(info.id)}/inbox`)).length) throw Error(changed)
      if (await stamp(live) !== await stamp(current.sessions)) throw Error(changed)
      // Hashing took a moment. Look once more, as close to the deletion as possible.
      const { updated } = live[0].info.time
      if ((await request(key, "session/active"))[id] || (await request(key, sessionPath(id)))?.time.updated !== updated) throw Error(changed)
    } catch (error) {
      // Nothing was touched. Clear the backup even if this job was cancelled.
      job.sending = true
      await forget(backup.id).catch(() => {})
      job.sending = false
      throw error
    }
    job.sending = true
    /** @type {string[]} */
    const notes = []
    try {
      await erase(key, current.sessions)
      await complete(key, next, notes)
    } catch (error) {
      try {
        const live = await find(key, id)
        if (live && await content(live) !== await content(original)) {
          // Only take away what this save wrote.
          if ((await request(key, "session/active"))[id] || live.messages.some((m, i) => m.id !== edited.messages[i]?.id)) throw Error("The session has new messages.")
          await erase(key, next.sessions)
        }
        await complete(key, current, notes)
      } catch (cause) {
        throw Error(`${message(error)}\nThe original could not be put back: ${message(cause)}\nIt is kept in ${backup.path}. Use /import recover to restore it.`)
      }
      await forget(backup.id).catch(() => {})
      throw Error(`${message(error)}\nThe original session was restored.`)
    }
    await forget(backup.id).catch(() => notes.push(`The backup of the original could not be marked as finished: ${backup.path}`))
    return notes
  }

  /**
   * Edit a session under its own ID.
   * @param {ServerInfo} server
   * @param {string} id
   * @param {Review} review
   */
  async function edit(server, id, review) {
    await checkVersion(server.key)
    await ready(id)
    const before = await snapshot(server.key, id)
    const [original] = before
    // Find out what stands in the way before anyone spends time on an edit.
    await inspect(server.key, before)
    const text = JSON.stringify(original)
    const edits = await review({ text }, `${place(server)} · ${original.info.location.directory}`)
    if (!edits) return
    const retitled = edits.title && edits.title !== original.info.title ? edits.title : undefined
    if (!edits.changes && !edits.additions) {
      if (retitled) await request(server.key, sessionPath(id), { title: retitled }, { method: "PATCH" })
      return { title: retitled || original.info.title || id, notes: [] }
    }
    /** @type {{ data: SessionData, notes: string[] }} */
    const { data, notes } = await rpc("replace", { text, changes: edits.changes, additions: edits.additions })
    const sessions = await snapshot(server.key, id)
    if (await basis(sessions[0]) !== await basis(original)) throw Error(changed)
    const extras = await inspect(server.key, sessions)
    const info = { ...sessions[0].info, ...(retitled ? { title: retitled } : {}) }
    const more = await swap(server, { sessions, extras }, { sessions: [{ info, messages: data.messages }, ...sessions.slice(1)], extras })
    return { title: info.title || id, notes: [...notes, ...more] }
  }

  /** @returns {Promise<Backup[]>} */
  const unfinished = async () => (await rpc("backup-list", {})).backups.filter((/** @type {Backup} */ b) => !b.done)
  /** @param {string} id */
  const forget = id => rpc("backup-done", { id })

  /**
   * How many of a backup's sessions are missing, and whether the edited one is there.
   * @param {ServerInfo} server
   * @param {Backup} backup
   */
  async function survey({ key }, { id }) {
    await checkVersion(key)
    /** @type {Family} */
    const { sessions } = await rpc("backup-read", { id })
    const present = await Promise.all(sessions.map(({ info }) => request(key, sessionPath(info.id))))
    return { exists: !!present[0], missing: present.filter(session => !session).length }
  }

  /**
   * Put back what an interrupted edit left missing. A session that exists keeps its content.
   * @param {ServerInfo} server
   * @param {Backup} backup
   */
  async function recover({ key }, { id }) {
    /** @type {Family} */
    const saved = await rpc("backup-read", { id })
    const present = await Promise.all(saved.sessions.map(({ info }) => request(key, sessionPath(info.id))))
    await projects(key, saved.sessions.filter((_, i) => !present[i]))
    /** @type {string[]} */
    const notes = []
    job.sending = true
    const added = await complete(key, saved, notes)
    await forget(id)
    return { added, notes }
  }

  /**
   * Return a session to its backed-up version, keeping subagent sessions as they are now.
   * @param {ServerInfo} server
   * @param {Backup} backup
   */
  async function restore(server, { id, sessionID }) {
    /** @type {Family} */
    const saved = await rpc("backup-read", { id })
    const sessions = await snapshot(server.key, sessionID)
    const extras = await inspect(server.key, sessions)
    const missing = saved.sessions.slice(1).filter(({ info }) => !sessions.some(row => row.info.id === info.id))
    await projects(server.key, missing)
    const notes = await swap(server, { sessions, extras }, { sessions: [saved.sessions[0], ...sessions.slice(1), ...missing], extras: { ...saved.extras, ...extras } }, id)
    await forget(id)
    return notes
  }

  return { rpc, request, sessionPath, history, pending, remove, run, reconcile, check, edit, unfinished, survey, recover, restore, forget }
}
