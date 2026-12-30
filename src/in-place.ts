import type { OpenCodeClient, SessionInfo, SessionTransferData } from "@opencode/client"
import type { Backups, SessionExtras } from "./backup"
import { errorMessage, errorTag, fail, ImportError } from "./errors"
import { parseNative } from "./formats/native"
import type { OpenCodeAdapter } from "./opencode-adapter"
import { canonical, fingerprint } from "./transfer"

// OpenCode has no endpoint to change a message. Saving an edit under the same
// session ID therefore removes the session, which also deletes its subagent
// sessions, and imports everything again. Nothing is removed until the
// originals are on disk, and any later failure puts them back.

/** Pauses between attempts at a request that may have failed in transit. */
export const RETRY_DELAYS: readonly number[] = [100, 300, 1000, 3000, 5000]
const REQUEST_MS = 60_000
const PAGE = 100

export interface SaveResult {
  session: SessionInfo
  /** Every session that was written again: the edited one, then its subagent sessions. Empty when only the title changed. */
  sessionIDs: string[]
  notes: string[]
}

const timeout = () => ({ signal: AbortSignal.timeout(REQUEST_MS) })
const missing = (error: unknown) => errorTag(error) === "SessionNotFoundError"
// A declared API error is the server's answer; anything else may be transport.
const answered = (error: unknown) => ["ConflictError", "InvalidRequestError", "SessionNotFoundError", "UnauthorizedError", "MessageNotFoundError"].includes(errorTag(error) ?? "")
const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`
const instead = (sessionID: string) => `Nothing was changed. To edit a copy instead, run /import session ${sessionID}.`

const model = (info: SessionInfo) => info.model && { ...info.model, variant: info.model.variant === "default" ? undefined : info.model.variant }
const filled = (value: object | undefined) => value && Object.keys(value).length ? value : undefined

// What import restores of a session's info. `updated` becomes the import time,
// a staged undo is applied afterwards, and clients move `viewed` on their own.
function restored(info: SessionInfo) {
  const { created, archived, idle, busy } = info.time
  return {
    id: info.id, parentID: info.parentID, fork: info.fork, projectID: info.projectID, location: info.location, title: info.title,
    agent: info.agent, model: model(info), cost: info.cost, tokens: info.tokens, metadata: filled(info.metadata), permissions: filled(info.permissions),
    created, archived, idle, busy: idle && busy ? Math.min(idle, busy) : undefined, outcome: idle ? info.outcome : undefined,
  }
}

// The parts of a session that an edit is based on. Times, usage and the title
// can still move after the last turn, so those come from the live session.
function basis({ info, messages }: SessionTransferData) {
  return canonical([info.id, info.parentID, info.location, info.agent, model(info), info.revert, filled(info.metadata), filled(info.permissions), messages])
}

function snapshot({ info, messages }: SessionTransferData) {
  const { updated: _, viewed: __, ...time } = info.time
  return fingerprint({ info: { ...info, time }, messages })
}

/** Whether a live session holds `expected`, allowing turns that were added since. */
function holds(live: SessionTransferData, expected: SessionTransferData): "exact" | "continued" | undefined {
  const size = expected.messages.length
  if (canonical(live.messages.slice(0, size)) !== canonical(expected.messages)) return
  if (live.messages.length > size) return "continued"
  return canonical(restored(live.info)) === canonical(restored(expected.info)) ? "exact" : undefined
}

const RUNNING = Symbol.for("opencode-import.in-place")
async function exclusive<T>(run: () => Promise<T>): Promise<T> {
  // Shared by plugin generations, so a hot reload cannot start a second save.
  const shared = globalThis as { [RUNNING]?: boolean }
  if (shared[RUNNING]) fail("busy", "Another session is still being saved. Try again in a moment.")
  shared[RUNNING] = true
  try { return await run() } finally { shared[RUNNING] = false }
}

export class InPlaceEditor {
  private readonly client: OpenCodeClient
  constructor(private readonly adapter: OpenCodeAdapter, private readonly backups: Backups, private readonly delays = RETRY_DELAYS) {
    this.client = adapter.client
  }

  /** Refuse a session that cannot be saved in place, before anyone spends time editing it. */
  async check(original: SessionTransferData, signal?: AbortSignal): Promise<void> {
    await this.ready(original.info.id)
    await this.inspect([original, ...await this.descendants(original.info.id, signal)], signal)
  }

  private async ready(sessionID: string) {
    if ((await this.backups.unfinished()).some(entry => entry.sessionID === sessionID)) {
      fail("unfinished", "An earlier edit of this session did not finish. Run /import recover first.")
    }
  }

  /** Save `edited` over the session that `original` was exported from. `onReplace` runs once it can no longer be cancelled. */
  save(input: { original: SessionTransferData; edited: SessionTransferData; signal?: AbortSignal; onReplace?: (sessionIDs: string[]) => void }): Promise<SaveResult> {
    return exclusive(async () => {
      const { original, signal } = input
      const sessionID = original.info.id
      if (input.edited.info.id !== sessionID) fail("identity", "The edit belongs to another session")
      const live = await this.adapter.export(sessionID, signal)
      if (basis(live) !== basis(original)) fail("source_changed", "The session changed while you were editing it, so nothing was saved. Open it for editing again.")
      const title = input.edited.info.title === original.info.title ? live.info.title : input.edited.info.title
      if (canonical(input.edited.messages) === canonical(live.messages)) {
        if (title !== undefined && title !== live.info.title) await this.client.session.update({ sessionID, title }, { signal })
        return { session: await this.client.session.get({ sessionID }, { signal }), sessionIDs: [], notes: [] }
      }
      const edited = parseNative({ info: { ...live.info, title }, messages: input.edited.messages })
      await this.ready(sessionID)

      const originals = [live, ...await this.descendants(sessionID, signal)]
      const extras = await this.inspect(originals, signal)
      const backup = await this.backups.write({ sessions: originals, serverID: this.adapter.serverLabel ?? "unknown", serverLabel: this.adapter.serverLabel, extras })
      try {
        await this.rehearse([edited, ...originals], signal)
        await this.unchanged(originals, signal)
        signal?.throwIfAborted()
      } catch (error) {
        await this.backups.discard(backup.id).catch(() => {})
        throw error
      }

      // From here a cancel is ignored: the save finishes or is undone.
      input.onReplace?.(originals.map(data => data.info.id))
      const notes = new Set<string>()
      try {
        await this.remove(originals)
        for (const data of [edited, ...originals.slice(1)]) await this.place(data, extras[data.info.id], notes)
      } catch (error) {
        const kept = await this.rollBack(edited, originals, extras, notes, backup, error)
        if (!kept) {
          await this.backups.done(backup.id).catch(() => {})
          fail("save", `The edit could not be saved, and the original session was restored. ${errorMessage(error)}`)
        }
      }
      try { await this.backups.done(backup.id) }
      catch { notes.add(`The edit was saved, but its backup could not be marked as finished: ${backup.path}`) }
      return { session: await this.client.session.get({ sessionID }, timeout()).catch(() => edited.info), sessionIDs: originals.map(data => data.info.id), notes: [...notes] }
    })
  }

  /** Bring back what an interrupted save removed. Sessions that exist are left as they are. */
  recover(id: string, signal?: AbortSignal): Promise<SaveResult & { restored: number }> {
    return exclusive(async () => {
      const { sessions, extras, path } = await this.backups.read(id)
      const root = sessions[0]!
      const present = await Promise.all(sessions.map(data => this.exists(data.info.id, signal)))
      await this.projects(sessions.filter((_, i) => !present[i]), signal)
      if (!present[0] && root.info.parentID && !await this.exists(root.info.parentID, signal)) {
        fail("parent", `This session's parent is not on the connected server, so it cannot be restored here. Its backup is kept in ${path}.`)
      }
      signal?.throwIfAborted()
      const notes = new Set<string>()
      for (const [i, data] of sessions.entries()) {
        if (!present[i]) await this.place(data, extras[data.info.id], notes)
        else if (i === 0) await this.settle(data, extras[data.info.id], notes)
      }
      await this.backups.done(id)
      return {
        session: await this.client.session.get({ sessionID: root.info.id }, timeout()).catch(() => root.info), sessionIDs: sessions.map(data => data.info.id),
        notes: [...notes], restored: present.filter(value => !value).length,
      }
    })
  }

  private async children(parentID: string, signal?: AbortSignal): Promise<string[]> {
    const ids: string[] = []
    let cursor: string | undefined
    do {
      const page = await this.client.session.list(cursor ? { cursor, limit: PAGE } : { parentID, limit: PAGE }, { signal })
      ids.push(...page.data.map(session => session.id))
      cursor = page.data.length ? page.cursor.next ?? undefined : undefined
    } while (cursor)
    return ids
  }

  /** IDs of every session below this one, parents first. */
  private async family(sessionID: string, signal?: AbortSignal): Promise<string[]> {
    const ids: string[] = []
    const seen = new Set([sessionID])
    for (const parent of seen) {
      for (const child of await this.children(parent, signal)) {
        if (seen.has(child)) continue
        seen.add(child)
        ids.push(child)
      }
    }
    return ids
  }

  private async descendants(sessionID: string, signal?: AbortSignal): Promise<SessionTransferData[]> {
    const result: SessionTransferData[] = []
    for (const id of await this.family(sessionID, signal)) result.push(await this.adapter.export(id, signal))
    return result
  }

  // Importing a session resolves its project from its directory again.
  private async projects(sessions: SessionTransferData[], signal?: AbortSignal) {
    const checked = new Map<string, string>()
    for (const { info } of sessions) {
      const { directory } = info.location
      if (!checked.has(directory)) {
        try { checked.set(directory, (await this.client.location.get({ location: { directory } }, { signal })).project.id) }
        catch (error) { signal?.throwIfAborted(); fail("location", `The session's directory is not available: ${directory} (${errorMessage(error)}). Nothing was changed.`) }
      }
      if (checked.get(directory) !== info.projectID) fail("location", `${directory} no longer belongs to the session's project, so the session could not be written back. Nothing was changed.`)
    }
  }

  /** Refuse when removal would lose something, and collect what must be put back by hand. */
  private async inspect(sessions: SessionTransferData[], signal?: AbortSignal): Promise<Record<string, SessionExtras>> {
    const { client } = this, options = { signal }
    const root = sessions[0]!.info
    const refuse = (reason: string): never => fail("in_place", `${reason} ${instead(root.id)}`)
    await this.projects(sessions, signal)
    if (root.parentID && !await this.exists(root.parentID, signal)) refuse("This session's parent no longer exists, and OpenCode needs it to save the session.")
    if (await client.experimental.session.side.metadata({ sessionID: root.id }, options)) refuse("This is a /btw side thread, which OpenCode can only save as a regular session.")
    const jobs = (await client.experimental.job.list({ sessionID: root.id, descendants: true }, options)).filter(job => job.status !== "cancelled")
    if (jobs.length) refuse(`This session has ${count(jobs.length, "background job")} that would be stopped or lose its result.`)

    const extras: Record<string, SessionExtras> = {}
    const push = await client.experimental.push.get(options).catch(() => { signal?.throwIfAborted(); return undefined })
    for (const { info, messages } of sessions) {
      const input = { sessionID: info.id }
      const whose = info.id === root.id ? "This session" : `Its subagent session "${info.title ?? info.id}"`
      const [sides, inbox, permissions, forms, terminals, instructions] = await Promise.all([
        client.experimental.session.side.list(input, options),
        client.session.inbox.list(input, options),
        client.permission.list(input, options),
        client.session.form.list(input, options),
        client.experimental.persistentPty.list(input, options).catch(error => { if (errorTag(error) === "ServiceUnavailableError") return []; throw error }),
        client.experimental.session.instructions.entry.list(input, options),
      ])
      if (sides.length) refuse(`${whose} has ${count(sides.length, "/btw side thread")}, which OpenCode would delete.`)
      if (inbox.length) refuse(`${whose} has ${count(inbox.length, "queued message")} that would be lost.`)
      if (permissions.length || forms.length) refuse(`${whose} is waiting for an answer.`)
      if (terminals.some(terminal => terminal.status === "running")) refuse(`${whose} has an open terminal that would be closed.`)
      if (info.revert?.files?.length) refuse(`${whose} has an undo that also changed files, and OpenCode could not redo those changes afterwards. Run /redo or send a message first.`)
      if (await this.unsettled(info.id, new Set(messages.map(message => message.id)), signal)) {
        refuse(`${whose} contains a reply or command that never finished, for example after a crash. OpenCode leaves it out of exports, so it would be lost.`)
      }
      const deviceBells = (push?.devices ?? []).flatMap(device => device.sessions[info.id] ? [{ deviceID: device.id, bell: device.sessions[info.id] }] : [])
      extras[info.id] = {
        ...(instructions.length ? { instructions } : {}),
        ...(push?.sessions[info.id] ? { bell: push.sessions[info.id] } : {}),
        ...(deviceBells.length ? { deviceBells } : {}),
      }
    }
    return extras
  }

  /** Whether the session has content that its export leaves out. */
  private async unsettled(sessionID: string, exported: Set<string>, signal?: AbortSignal): Promise<boolean> {
    let cursor: string | undefined
    do {
      const page = await this.client.message.list(cursor ? { sessionID, cursor, limit: PAGE } : { sessionID, limit: PAGE }, { signal })
      for (const message of page.data) {
        if (exported.has(message.id)) continue
        if (message.type !== "assistant" || message.content.some(part => part.type === "tool" || part.text.trim())) return true
      }
      cursor = page.data.length ? page.cursor.next ?? undefined : undefined
    } while (cursor)
    return false
  }

  // While the sessions exist, OpenCode reads and validates an import before it
  // answers that the ID is taken. Anything else, such as a proxy's size limit,
  // would also stop the originals from being written back.
  private async rehearse(sessions: SessionTransferData[], signal?: AbortSignal) {
    for (const data of sessions) {
      try { await this.client.experimental.session.import({ ...data, location: data.info.location }, { signal }) }
      catch (error) {
        if (errorTag(error) === "ConflictError") continue
        signal?.throwIfAborted()
        fail("rehearsal", `The server would not accept the session back, so nothing was changed. ${errorMessage(error)}`)
      }
      fail("source_changed", "The session was deleted while it was being saved, and its latest version was imported again.")
    }
  }

  /** Last look before removal, with the edited session checked last. */
  private async unchanged(sessions: SessionTransferData[], signal?: AbortSignal) {
    const changed = () => fail("source_changed", "The session changed while it was being saved, so nothing was changed. Try again when it is idle.")
    const ids = sessions.map(data => data.info.id)
    if (canonical([ids[0], ...await this.family(ids[0]!, signal)]) !== canonical(ids)) changed()
    for (const data of sessions.toReversed()) {
      if ((await this.client.session.inbox.list({ sessionID: data.info.id }, { signal })).length) changed()
      if (snapshot(await this.client.experimental.session.export({ sessionID: data.info.id }, { signal })) !== snapshot(data)) changed()
    }
    const active = await this.client.session.active({ signal })
    if (ids.some(id => active[id])) changed()
  }

  /** Repeat a request that may not have reached the server until its effect can be seen. */
  private async until(attempt: () => Promise<boolean>): Promise<void> {
    let last: unknown
    for (const delay of [0, ...this.delays]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay))
      try { if (await attempt()) return }
      catch (error) {
        if (error instanceof ImportError || answered(error)) throw error
        last = error
      }
    }
    throw last ?? new Error("The server did not confirm the change")
  }

  private async read(sessionID: string): Promise<SessionTransferData | undefined> {
    try { return await this.client.experimental.session.export({ sessionID }, timeout()) }
    catch (error) { if (missing(error)) return undefined; throw error }
  }

  private async exists(sessionID: string, signal?: AbortSignal): Promise<boolean> {
    try { await this.client.session.get({ sessionID }, signal ? { signal } : timeout()); return true }
    catch (error) { if (missing(error)) return false; throw error }
  }

  // The server removes the session first and its descendants after it, so a lost
  // response can leave some behind. Removing each one makes the outcome certain.
  private async remove(sessions: SessionTransferData[]) {
    for (const { info } of sessions) {
      await this.until(async () => {
        if (!await this.exists(info.id)) return true
        try { await this.client.session.remove({ sessionID: info.id }, timeout()) }
        catch (error) { if (!missing(error)) throw error }
        return !await this.exists(info.id)
      })
    }
  }

  /** Import a session under its own ID and confirm what the server stored. */
  private async place(data: SessionTransferData, extras: SessionExtras | undefined, notes: Set<string>) {
    await this.until(async () => {
      let failure: unknown
      if (!await this.exists(data.info.id)) {
        try { await this.client.experimental.session.import({ ...data, location: data.info.location }, timeout()) }
        catch (error) { failure = error }
      }
      const live = await this.read(data.info.id)
      if (live) return holds(live, data) !== undefined || fail("readback", `Session ${data.info.id} was not stored as it was sent`)
      if (failure) throw failure
      return false
    })
    await this.settle(data, extras, notes, true)
  }

  /** Put back what an import leaves out. Safe to repeat. */
  private async settle(data: SessionTransferData, extras: SessionExtras | undefined, notes: Set<string>, placed = false) {
    const sessionID = data.info.id
    const { experimental, session } = this.client
    const { revert } = data.info
    if (revert) await this.until(async () => {
      const live = await this.read(sessionID)
      if (!live || live.info.revert) return true
      // Without its staged undo the tail would count as active history. When the
      // session was not placed just now, only do this for an edited history that
      // has not moved on: a redo may have cleared the undo since.
      const stale = live.messages.at(-1)?.id === data.messages.at(-1)?.id && live.messages.some(message => message.id === revert.messageID)
      if (!stale || !placed && canonical(live.messages) === canonical(data.messages)) return true
      await session.revert.stage({ sessionID, messageID: revert.messageID, files: false }, timeout())
      return true
    })
    if (extras?.instructions?.length) await this.until(async () => {
      const present = new Set((await experimental.session.instructions.entry.list({ sessionID }, timeout())).map(entry => entry.key))
      for (const { key, value } of extras.instructions!) {
        if (!present.has(key)) await experimental.session.instructions.entry.put({ sessionID, key, value: value as never }, timeout())
      }
      return true
    })
    try {
      if (extras?.bell) await experimental.push.session.set({ sessionID, ...extras.bell as { level: "all" } }, timeout())
      for (const { deviceID, bell } of extras?.deviceBells ?? []) await experimental.push.device.session.set({ deviceID, sessionID, ...bell as { level: "all" } }, timeout())
    } catch { notes.add("The session's phone notification setting could not be restored.") }
  }

  /** Undo a failed save. Returns true when the edit turned out to be in use and was kept. */
  private async rollBack(
    edited: SessionTransferData, originals: SessionTransferData[], extras: Record<string, SessionExtras>,
    notes: Set<string>, backup: { path: string }, cause: unknown,
  ): Promise<boolean> {
    try {
      const sessionID = edited.info.id
      let live: SessionTransferData | undefined
      await this.until(async () => { live = await this.read(sessionID); return true })
      // One history can be the start of the other, so the longest match decides.
      const match = live && [originals[0]!, edited].flatMap(data => { const state = holds(live!, data); return state ? [{ data, state }] : [] })
        .sort((a, b) => b.data.messages.length - a.data.messages.length)[0]
      if (live && !match) fail("conflict", "The session was changed by something else")
      const kept = match?.data === edited && match.state === "continued"
      if (match?.data === edited && !kept) await this.remove(originals)
      for (const data of kept ? originals.slice(1) : originals) await this.place(data, extras[data.info.id], notes)
      return kept
    } catch (error) {
      fail("restore", `The edit could not be saved (${errorMessage(cause)}), and restoring the original failed too (${errorMessage(error)}). The original is kept in ${backup.path}. Run /import recover to restore it.`)
    }
  }
}
