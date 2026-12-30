import { basename, extname } from "node:path"
import { randomUUID } from "node:crypto"
import type { SessionTransferData } from "@opencode/client"
import type { Plugin } from "@opencode/plugin/tui"
import type { Document, ImportSource, PendingImport, RecentImport } from "./types"
import { parseArguments, type CommandInput } from "./arguments"
import { OpenCodeAdapter } from "./opencode-adapter"
import { clearPending, importDocument, type PendingStore } from "./command"
import { checkSize, DEFAULT_MAX_BYTES, readSource } from "./sources"
import { parseDocument } from "./formats/detect"
import { ConversationChoice } from "./formats/external"
import { editedCopy, review, type Addition, type Change } from "./review"
import { replaceHistory } from "./replace"
import { Backups, type BackupInfo } from "./backup"
import { InPlaceEditor } from "./in-place"
import { errorMessage, errorTag, fail, ImportError } from "./errors"
import { OwnedDialogs } from "./dialogs"
import { followReplacement, openImportedSession } from "./session-view"
import { describeSource, prune, recentImports, timeAgo, toRecent, type RecentStore } from "./history"

type Context = Plugin.Context
// An issue about the whole document has the path "$", which means nothing in a dialog.

export function setup(context: Context, backups = new Backups()) {
  const adapter = new OpenCodeAdapter(context.client)
  const editor = new InPlaceEditor(adapter, backups)
  const configured = context.options.maxBytes ?? DEFAULT_MAX_BYTES
  if (typeof configured !== "number" || !Number.isSafeInteger(configured) || configured < 1) fail("options", "maxBytes must be a positive integer")
  const maxBytes = configured
  const generation = randomUUID()
  const [state, update] = context.storage.memory("ui", { initial: { busy: false, path: "", paste: "", generation: "" } })
  update(draft => { draft.generation = generation; draft.busy = false })
  const [pending, save] = context.storage.store("pending-v1", { initial: { entries: {} as Record<string, PendingImport> } })
  const store: PendingStore = {
    list: () => Object.values(pending.entries),
    put: value => save(draft => { draft.entries[value.operationID] = value }),
    remove: operationID => save(draft => { delete draft.entries[operationID] }),
  }
  const [historyEntries, saveHistory] = context.storage.store("history-v1", { initial: { entries: {} as Record<string, RecentImport> } })
  const history: RecentStore = {
    list: () => recentImports(historyEntries.entries),
    put: value => saveHistory(draft => { draft.entries = prune({ ...draft.entries, [value.operationID]: value }) }),
    remove: operationID => saveHistory(draft => { const entries = { ...draft.entries }; delete entries[operationID]; draft.entries = entries }),
  }
  let controller: AbortController | undefined
  let disposed = false
  const current = () => !disposed && state.generation === generation
  const dialogs = new OwnedDialogs(context.ui.dialog, () => state.generation === generation)
  function check(signal: AbortSignal) {
    signal.throwIfAborted()
    if (!current()) throw new DOMException("Plugin generation changed", "AbortError")
  }
  async function openSession(sessionID: string, signal: AbortSignal, title = "Imported", related: string[] = []): Promise<boolean> {
    try { await openImportedSession(context, sessionID, signal, current, related); return true }
    catch (error) {
      check(signal)
      context.ui.toast.show({ title, message: `Open ${sessionID} using /sessions (${errorMessage(error)})`, sessionID, variant: "success" })
      return false
    }
  }

  async function saveInPlace(original: SessionTransferData, edited: { changes: Change; additions: Addition[]; title?: string }, signal: AbortSignal) {
    const sessionID = original.info.id
    const { data, notes } = replaceHistory(original, edited.changes, edited.additions, edited.title)
    checkSize(JSON.stringify(data), maxBytes)
    const view = followReplacement(context, sessionID)
    let replaced: string[] = []
    // A cancel no longer applies once the session is being replaced, so the view
    // is brought back independently of it.
    async function reopen() {
      if (replaced.length) await view.settled()
      if (!current()) return false
      const opened = await openSession(sessionID, AbortSignal.timeout(15_000), "Saved", replaced)
      if (opened) view.restoreTab()
      return opened
    }
    try {
      const result = await editor.save({ original, edited: data, signal, onReplace: sessionIDs => {
        replaced = sessionIDs
        if (current()) context.ui.toast.show({ message: `Saving ${data.messages.length} messages…`, variant: "info" })
      } })
      if (!await reopen()) return
      context.ui.toast.show({ title: "Saved", message: result.session.title ?? "Session updated", variant: "success", sessionID })
      const details = replaced.length ? [...notes, ...result.notes] : result.notes
      if (details.length && !signal.aborted) await dialogs.run(() => context.ui.dialog.alert({ title: "Edit details", message: details.join("\n\n") }), signal)
    } catch (error) {
      const lost = error instanceof ImportError && error.issues[0]?.code === "restore"
      if (replaced.length && !lost) await reopen().catch(() => false)
      if (!lost || !current()) throw error
      // The path of the backup must not disappear with a toast.
      await dialogs.run(() => context.ui.dialog.alert({ title: "The session needs recovery", message: errorMessage(error) }), new AbortController().signal)
    } finally { view.stop() }
  }

  async function recoverEdit(entry: BackupInfo, signal: AbortSignal) {
    const confirmed = await dialogs.run(() => context.ui.dialog.confirm({
      title: `Restore ${entry.title}`,
      message: `An edit of this session on ${entry.serverLabel ?? "the original server"} did not finish. Sessions that are missing from the connected server${adapter.serverLabel ? ` (${adapter.serverLabel})` : ""} are restored from the backup. Existing ones are kept.`,
      label: { confirm: "Restore" },
    }), signal)
    if (!confirmed) return
    const view = followReplacement(context, entry.sessionID)
    try {
      const result = await editor.recover(entry.id, signal)
      if (result.restored) await view.settled()
      if (!current()) return
      if (!await openSession(entry.sessionID, AbortSignal.timeout(15_000), "Recovered", result.sessionIDs)) return
      context.ui.toast.show({ title: "Recovered", message: result.restored ? "The original session was restored" : "The session was still in place", variant: "success", sessionID: entry.sessionID })
      if (result.notes.length) await dialogs.run(() => context.ui.dialog.alert({ title: "Recovery details", message: result.notes.join("\n\n") }), signal)
    } finally { view.stop() }
  }

  async function pickSession(signal: AbortSignal, editing: boolean): Promise<string | undefined> {
    let cursor: string | undefined
    while (true) {
      const page = await context.client.session.list({ cursor, limit: 30 }, { signal })
      check(signal)
      const selected = await dialogs.run(() => context.ui.dialog.select({
        title: editing ? "Edit a session" : "Import an existing session",
        options: [
          { title: "Enter session ID…", value: "manual" },
          ...page.data.map(session => ({ title: session.title ?? session.id, value: session.id, description: session.location.directory })),
          // The last page has a cursor too.
          ...(page.data.length === 30 && page.cursor.next ? [{ title: "Next page…", value: "next" }] : []),
          ...(cursor ? [{ title: "First page…", value: "first" }] : []),
        ],
      }), signal)
      if (!selected) return
      signal.throwIfAborted()
      if (selected === "next") { cursor = page.cursor.next ?? undefined; continue }
      if (selected === "first") { cursor = undefined; continue }
      if (selected === "manual") return dialogs.run(() => context.ui.dialog.prompt({ title: "Source session ID", placeholder: "ses_…" }), signal)
      return selected
    }
  }

  async function recover(signal: AbortSignal) {
    check(signal)
    const entries = store.list()
    const edits = await backups.unfinished()
    check(signal)
    if (!entries.length && !edits.length) { context.ui.toast.show({ message: "No unfinished imports or edits", variant: "info" }); return }
    const operationID = await dialogs.run(() => context.ui.dialog.select({
      title: "Recover an interrupted import or edit",
      options: [
        ...edits.map(edit => ({ value: edit.id, title: edit.title, description: `Unfinished edit · ${timeAgo(edit.created)} · ${edit.serverLabel ?? "Original server"} · ${edit.sessionID}` })),
        ...entries.map(p => ({ value: p.operationID, title: p.title, description: `${p.serverLabel ?? "Original server"} · ${p.phase ?? "pending"} · ${p.destination} · ${p.sessionID}` })),
      ],
      actions: [{ bind: "ctrl+d", title: "Forget record", onTrigger: (id: string) => {
        const edit = edits.find(entry => entry.id === id)
        void (edit ? backups.done(id) : store.remove(id)).then(() => {
          if (!current()) return
          dialogs.close()
          context.ui.toast.show({ message: edit ? `The backup is kept for now: ${edit.path}` : "Recovery record removed; session data is retained", variant: "info" })
        }, error => { if (current()) context.ui.toast.show({ message: errorMessage(error), variant: "error" }) })
      } }],
    }), signal)
    if (!operationID) return
    check(signal)
    const unfinished = edits.find(edit => edit.id === operationID)
    if (unfinished) { await recoverEdit(unfinished, signal); return }
    const entry = entries.find(p => p.operationID === operationID)!
    const session = await adapter.reconcile(entry, signal)
    check(signal)
    if (!session) {
      await dialogs.run(() => context.ui.dialog.alert({ title: "Import not found on this server", message: `Reconnect to ${entry.serverLabel ?? "the original server"}, or forget the record in the recovery picker. Destination: ${entry.destination}` }), signal)
      return
    }
    const note = await clearPending(store, entry.operationID)
    check(signal)
    try { await history.put(toRecent(entry)) } catch { /* history is best effort */ }
    if (!await openSession(session.id, signal)) return
    context.ui.toast.show({ message: `Recovered ${entry.count} messages`, variant: "success", sessionID: session.id })
    if (note) await dialogs.run(() => context.ui.dialog.alert({ title: "Recovery details", message: note }), signal)
  }

  async function openRecent(entry: RecentImport, signal: AbortSignal): Promise<void> {
    let found = context.data.session.get(entry.sessionID)
    if (!found) {
      try { found = await context.client.session.get({ sessionID: entry.sessionID }, { signal }) }
      catch (error) { if (errorTag(error) !== "SessionNotFoundError") throw error }
    }
    if (!found) {
      const origin = entry.serverLabel === undefined ? "" : ` It may have been deleted, or it was imported from ${entry.serverLabel}.`
      await dialogs.run(() => context.ui.dialog.alert({ title: "Imported session not found", message: `${entry.title} (${entry.sessionID}) is no longer on this server.${origin} Remove the entry with Ctrl+D in /import history.` }), signal)
      return
    }
    await openSession(entry.sessionID, signal)
  }

  // Enter opens the imported session, Ctrl+R repeats a file or session import,
  // and Ctrl+D removes the entry without touching the session.
  async function pickHistory(signal: AbortSignal): Promise<CommandInput | undefined> {
    while (true) {
      const entries = history.list()
      if (!entries.length) { context.ui.toast.show({ message: "No import history", variant: "info" }); return }
      let again: CommandInput | undefined
      let removed = false
      const selected = await dialogs.run(() => context.ui.dialog.select({
        title: "Recent imports",
        options: entries.map(entry => ({
          value: entry.operationID,
          // Show the session's current title when the TUI already has it cached.
          title: context.data.session.get(entry.sessionID)?.title ?? entry.title,
          description: `${timeAgo(entry.importedAt)} · ${describeSource(entry.source)} · ${entry.count} messages`,
        })),
        actions: [
          { bind: "ctrl+r", title: "Import again", onTrigger: (id: string) => {
            const entry = entries.find(e => e.operationID === id)
            if (entry?.source?.kind === "file") again = { kind: "file", value: entry.source.path }
            else if (entry?.source?.kind === "session") again = { kind: "session", value: entry.source.sessionID }
            if (again) dialogs.close()
            else context.ui.toast.show({ message: entry?.source?.kind === "paste" ? "Pasted transcripts are not stored, so this import cannot be repeated" : "The source of this import was not recorded", variant: "info" })
          } },
          { bind: "ctrl+d", title: "Remove from history", side: "right", onTrigger: (id: string) => {
            void history.remove(id).then(() => {
              if (!current()) return
              removed = true
              dialogs.close()
            }, error => { if (current()) context.ui.toast.show({ message: errorMessage(error), variant: "error" }) })
          } },
        ],
      }), signal)
      check(signal)
      if (again) return again
      if (removed || !selected) return
      const entry = entries.find(e => e.operationID === selected)
      if (!entry) continue
      await openRecent(entry, signal)
      return
    }
  }

  async function decode(text: string, path: string, signal: AbortSignal) {
    try { return parseDocument(text, path) }
    catch (error) {
      if (!(error instanceof ConversationChoice)) throw error
      const index = await dialogs.run(() => context.ui.dialog.select({
        title: "ChatGPT · Choose a conversation",
        options: error.titles.map((title, i) => ({ title, value: String(i) })),
      }), signal)
      return index ? parseDocument(text, path, Number(index)) : undefined
    }
  }

  async function edit(document: Document, initial: string | undefined, signal: AbortSignal, inPlace: boolean) {
    const preview = review(document)
    const changes: Change = {}
    const removed = inPlace ? "removed" : "excluded"
    type Entry = (typeof preview.messages)[number] & { source?: number; added?: Addition }
    const rows: Entry[] = preview.messages.map((row, source) => ({ ...row, source }))
    const label = (row: Entry) => row.tool ? `Tool output: ${row.tool}` : row.role === "system" ? "System update" : row.role
    async function insert(at: number) {
      const role = await dialogs.run(() => context.ui.dialog.select({
        title: `Add message at #${at + 1}`,
        options: [{ title: "User", value: "user" }, { title: "Assistant", value: "assistant" },
          ...(document.format === "native" ? [{ title: "System update", value: "system" }] : [])],
      }), signal)
      if (role !== "user" && role !== "assistant" && role !== "system") return
      const content = await dialogs.run(() => context.ui.dialog.prompt({ title: `New ${role} message` }), signal)
      if (!content?.trim()) return
      const added = { role, content, at: rows.slice(0, at).filter(row => !row.added).length } satisfies Addition
      rows.splice(at, 0, { role, content, added })
    }
    let title = initial ?? preview.title
    while (true) {
      const additions = rows.flatMap(row => row.added ? [row.added] : [])
      const changed = Object.keys(changes).length > 0 || additions.length > 0
      const selected = rows.filter(row => row.source === undefined || changes[row.source] !== null).length
      const action = await dialogs.run(() => context.ui.dialog.select({
        title: `Relay · ${title || "Untitled"} · ${selected}/${rows.length} turns`,
        options: [
          ...(inPlace
            ? (selected || !rows.length) && (changed || title !== preview.title) ? [{ title: "Save changes", value: "save", description: "Updates this session. The original is backed up first." }] : []
            : !rows.length || selected ? [{
              title: selected < rows.length && document.format === "native" ? "Import as text only" : changed ? "Import with changes" : "Import",
              value: "save", description: preview.notice || "The source stays unchanged",
            }] : []),
          { title: inPlace ? "Rename session" : "Rename", value: "rename" },
          { title: "Add message at end", value: "append" },
          ...rows.map((turn, i) => ({
            title: `${i + 1} · ${label(turn)}${turn.added ? " · new" : changes[turn.source!] === null ? ` · ${removed}` : changes[turn.source!] !== undefined ? " · edited" : ""}`,
            value: String(i), description: (turn.added?.content ?? changes[turn.source!] ?? turn.content).slice(0, 120).replace(/\s+/g, " "),
          })),
        ],
      }), signal)
      if (!action) return
      if (action === "save") return { title, changes, additions }
      if (action === "append") { await insert(rows.length); continue }
      if (action === "rename") {
        const name = await dialogs.run(() => context.ui.dialog.prompt({ title: "Session title", value: title ?? "" }), signal)
        title = name?.trim() || title
        continue
      }
      const i = Number(action), turn = rows[i]!
      const choice = await dialogs.run(() => context.ui.dialog.select({
        title: `Turn ${i + 1} · ${label(turn)}`,
        options: [
          { title: turn.tool ? "Edit saved output" : "Edit text", value: "edit" },
          { title: "Add before", value: "before" },
          { title: "Add after", value: "after" },
          ...(turn.added ? [{ title: "Remove new message", value: "remove" }] : [
            { title: inPlace ? "Remove from session" : "Exclude", value: "exclude" },
            { title: "Restore original", value: "reset" },
          ]),
        ],
      }), signal)
      if (choice === "before" || choice === "after") {
        let at = choice === "before" ? i : i + 1
        while (rows[at]?.continues) at += choice === "before" ? -1 : 1
        await insert(at)
        continue
      }
      if (choice === "remove") { rows.splice(i, 1); continue }
      const source = turn.source!
      if (choice === "exclude") changes[source] = null
      if (choice === "reset") delete changes[source]
      if (choice === "edit") {
        const text = await dialogs.run(() => context.ui.dialog.prompt({
          title: turn.tool ? `Edit saved output · ${turn.tool} · #${i + 1}` : `Edit ${turn.role} message · #${i + 1}`,
          value: turn.added?.content ?? changes[source] ?? turn.content,
        }), signal)
        if (turn.added) {
          if (text?.trim()) turn.added.content = text
        } else if (inPlace && !turn.tool && text !== undefined && !text.trim()) {
          context.ui.toast.show({ message: "Remove the message instead of saving it empty", variant: "info" })
        } else if (text === turn.content) delete changes[source]
        else if (text !== undefined) changes[source] = text
      }
    }
  }

  async function collect(command: CommandInput, signal: AbortSignal, editing: boolean): Promise<{ document: Document; fallbackTitle?: string; origin: ImportSource; repeated?: boolean } | undefined> {
    let request: CommandInput = command
    let kind = request.kind
    if (kind === "pick") {
      const unfinished = store.list().length > 0 || (await backups.unfinished()).length > 0
      check(signal)
      const choice = await dialogs.run(() => context.ui.dialog.select({
        title: editing ? "Edit a session, or a transcript to import" : "Import conversation",
        options: [
          ...(editing ? [{ title: "Existing session", value: "session", description: "Edit it in place on the connected server" }] : []),
          { title: "Local transcript/session file", value: "file", description: "JSON, JSONL or structured Markdown on this machine" },
          { title: "Paste a transcript", value: "paste", description: "Multiline JSON or Markdown" },
          ...(editing ? [] : [{ title: "Existing session", value: "session", description: "Import it again as a separate session" }]),
          ...(history.list().length ? [{ title: "Recent imports", value: "history", description: "Reopen or repeat previous imports" }] : []),
          ...(unfinished ? [{ title: "Recover interrupted import or edit", value: "recover" }] : []),
        ],
      }), signal)
      if (!choice) return
      kind = choice as CommandInput["kind"]
    }
    check(signal)
    if (kind === "recover") { await recover(signal); return }
    const repeated = kind === "history"
    if (repeated) {
      const again = await pickHistory(signal)
      if (!again) return
      request = again
      kind = again.kind
    }
    if (kind === "session") {
      const sessionID = request.kind === "session" ? request.value : await pickSession(signal, editing)
      if (!sessionID) return
      const sourceSessionID = sessionID.trim()
      const data = await adapter.export(sourceSessionID, signal)
      checkSize(JSON.stringify(data), maxBytes)
      return { document: { format: "native", data }, origin: { kind: "session", sessionID: sourceSessionID }, repeated }
    }
    if (kind === "paste") {
      const text = await dialogs.run(() => context.ui.dialog.prompt({
        title: "Paste JSON or Markdown",
        description: "Paste JSON, JSONL or structured Markdown, including newlines. Escape cancels.",
        value: state.paste,
      }), signal)
      if (text === undefined) return
      check(signal)
      checkSize(text, maxBytes)
      update(draft => { draft.paste = text })
      const document = await decode(text, "", signal)
      if (document) return { document, origin: { kind: "paste" } }
      return
    }
    const path = request.kind === "file" ? request.value : await dialogs.run(() => context.ui.dialog.prompt({ title: "Local transcript file", value: state.path, placeholder: "C:\\…\\conversation.transcript.json" }), signal)
    if (!path) return
    check(signal)
    update(draft => { draft.path = path })
    const source = await readSource(path, { maxBytes, signal })
    const document = await decode(source.text, source.path, signal)
    if (document) return { document, fallbackTitle: basename(source.path, extname(source.path)).replace(/\.transcript$/, ""), origin: { kind: "file", path: source.path } }
  }

  async function run(raw?: string, editing = false) {
    if (!current() || state.busy) return
    update(draft => { draft.busy = true })
    controller = new AbortController()
    const signal = controller.signal
    let saving = false
    try {
      const command = parseArguments(raw)
      // Capture location and selection before opening dialogs or awaiting network I/O.
      const route = context.ui.router.current()
      const fallbackLocation = { ...(context.location ?? context.data.location.default()) }
      const selectedModel = context.ui.model.current()
      const selected = selectedModel ? { ...selectedModel } : undefined
      const active = route.type === "session"
        ? context.data.session.get(route.sessionID) ?? await context.client.session.get({ sessionID: route.sessionID }, { signal })
        : undefined
      const location = { ...(active?.location ?? fallbackLocation) }
      const selection = {
        agent: active?.agent ?? (typeof context.options.defaultAgent === "string" ? context.options.defaultAgent : undefined),
        model: selected ? { providerID: selected.providerID, id: selected.modelID, ...(selected.variant ? { variant: selected.variant } : {}) } : active?.model,
      }
      await adapter.checkVersion(signal)
      check(signal)
      if (command.kind === "recover") { await recover(signal); return }
      const source = await collect(editing && command.kind === "pick" && route.type === "session"
        ? { kind: "session", value: route.sessionID } : command, signal, editing)
      if (!source) return
      // Repeating an import from the history makes a new session, as it did the first time.
      if (editing && source.origin.kind === "session" && !source.repeated && source.document.format === "native") {
        saving = true
        await editor.check(source.document.data, signal)
        check(signal)
        const edited = await edit(source.document, command.title, signal, true)
        if (!edited) return
        check(signal)
        await saveInPlace(source.document.data, edited, signal)
        return
      }
      if (editing || !["transcript", "markdown", "native"].includes(source.document.format)) {
        const edited = await edit(source.document, command.title, signal, false)
        if (!edited) return
        if (Object.keys(edited.changes).length || edited.additions.length) source.document = editedCopy(source.document, edited.changes, edited.additions)
        command.title = edited.title
      }
      check(signal)
      const destination = await adapter.destination(location, selection, signal)
      check(signal)
      context.ui.toast.show({ message: `Importing ${source.document.data.messages.length} messages…`, variant: "info" })
      const result = await importDocument({ ...source, destination, adapter, store, title: command.title, signal, maxBytes, source: source.origin })
      try { await history.put(toRecent(result.prepared.pending)) }
      catch { result.prepared.notes.push("The import succeeded, but it could not be added to the recent-import history.") }
      if (!current()) return
      if (signal.aborted) {
        context.ui.toast.show({ title: "Imported", message: `Completed before cancellation; open ${result.session.id} using /sessions`, sessionID: result.session.id, variant: "success" })
        return
      }
      if (!await openSession(result.session.id, signal)) return
      update(draft => { draft.paste = "" })
      context.ui.toast.show({ title: "Imported", message: `${result.prepared.pending.count} messages`, variant: "success", sessionID: result.session.id })
      if (result.prepared.notes.length) await dialogs.run(() => context.ui.dialog.alert({ title: "Import details", message: result.prepared.notes.join("\n\n") }), signal)
    } catch (error) {
      if (current()) {
        const aborted = signal.aborted
        context.ui.toast.show(saving
          ? { title: aborted ? "Edit cancelled" : "The edit was not saved", message: aborted ? "The session was not changed." : errorMessage(error), variant: aborted ? "info" : "error", duration: 12_000 }
          : { title: aborted ? "Import cancelled" : "Import failed", message: aborted ? "Use /import recover if the request reached the server." : errorMessage(error), variant: aborted ? "info" : "error", duration: 8000 })
      }
    } finally {
      if (state.generation === generation) update(draft => { draft.busy = false })
      controller = undefined
    }
  }

  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      { id: "opencode-import.import", title: "Import conversation", group: "Import", palette: true, slash: { name: "import", arguments: true }, run: raw => run(raw) },
      { id: "opencode-import.cancel", title: "Cancel import or edit", group: "Import", palette: true, slash: { name: "import-cancel" }, enabled: () => state.busy, run: () => { controller?.abort() } },
      { id: "opencode-import.edit", title: "Relay: Edit session", group: "Import", palette: true, slash: { name: "import-edit", arguments: true }, run: raw => run(raw, true) },
    ],
  }))
  void backups.unfinished().then(edits => {
    // A recent one may still be running in another window.
    const edit = edits.find(entry => Date.now() - entry.created > 60_000)
    if (edit && current()) context.ui.toast.show({ title: "An edit did not finish", message: `Run /import recover to check ${edit.title}.`, variant: "warning", duration: 12_000 })
  }, () => {})
  return () => {
    dialogs.close()
    disposed = true
    controller?.abort()
    if (state.generation === generation) update(draft => { draft.busy = false })
  }
}
