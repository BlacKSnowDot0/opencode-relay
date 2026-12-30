const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const transfer = require("./transfer")

/** @typedef {import("./transfer").Entry} Entry */
/** @typedef {import("./transfer").Job} Job */
/** @typedef {import("./transfer").ModelRef} ModelRef */
/** @typedef {import("./transfer").Pending} Pending */
/** @typedef {import("./transfer").Source} Source */
/** @typedef {ReturnType<typeof transfer>} Api */

module.exports = plugin.defineWindow(ctx => {
  const { Dialog, Sessions, Servers, Composer, Workspace, Toast, Tabs, Store, System } = ctx.services
  const prefs = Store.Value("prefs", /** @type {Record<string, ModelRef>} */ ({}))
  const changed = ctx.CreateSignal()
  const title = ctx.CreateEditor()
  const content = ctx.CreateEditor()
  const review = require("./review")(ctx)
  let lastPath = ""
  /** @type {Job | undefined} */
  let active
  /** @type {ToastHandle | undefined} */
  let loading
  /** @type {((source: Source | null) => void) | undefined} */
  let finishPaste
  /** @type {{ sessionID: string, serverID: string, model: ModelRef } | undefined} */
  let apply

  /** @param {boolean} submit */
  function finish(submit) {
    const resolve = finishPaste
    finishPaste = undefined
    Dialog.Close()
    resolve?.(submit ? { kind: "paste", text: content.Text() } : null)
  }

  ctx.AddDialog({
    id: "paste", title: "Relay  /  Paste JSON, JSONL or Markdown", size: "large",
    onDismiss: () => finish(false),
    render: view => view.Memo("paste", `${title.Version()}:${content.Version()}`, () =>
      ui.col({ w: "full", h: "full", pad: 16, gap: 12 }, [
        ui.text("Session title (optional)"),
        ui.field({ editor: title, placeholder: "Use the transcript title", w: "full" }),
        ui.text("Transcript"),
        ui.field({
          editor: content, multiline: true, mono: true, w: "full", grow: 1,
          placeholder: "# Conversation title\n\n## User\n…\n\n## Assistant\n…",
          onSubmit: view.Handler(() => finish(true)),
        }),
        ui.row({ gap: 8 }, [
          ui.button({ text: "Cancel", onPress: view.Handler(() => finish(false)) }),
          ui.button({ text: "Review", disabled: !content.Text().trim(), onPress: view.Handler(() => finish(true)) }),
        ]),
      ])),
  })

  function cancel() {
    if (!active) return
    active.cancelled = true
    review.cancel()
    if (finishPaste) finish(false)
    if (active.sending) Toast.Info(active.editing ? "The session is already being saved. Finishing first…" : "Checking whether the import completed…")
  }
  ctx.Disposing.Connect(cancel)

  /** @param {string} key */
  function serverFor(key) {
    const server = Servers.List().find(s => s.key === key)
    if (!server) throw Error(`Server ${key} is not connected`)
    return server
  }

  /** @param {string} title @param {DialogSelectOption[]} options */
  function select(title, options) {
    return Dialog.SelectAsync({ title, options, placeholder: "Filter…" })
  }

  /** @param {string} title */
  async function pickServer(title) {
    const key = await select(title, Servers.List().map(s => ({
      value: s.key, label: s.name || s.key, description: `${s.isLocal ? "Local" : "Remote"} · ${s.state}`,
    })))
    return key ? serverFor(key) : undefined
  }

  /** @param {Api} api @param {ServerInfo} server */
  async function directoryFor(api, server) {
    /** @type {{ name?: string, canonical: string }[]} */
    const projects = await api.request(server.key, "project")
    if (projects.length === 1) return projects[0].canonical
    if (projects.length) {
      const chosen = await select("Choose destination project", [
        ...projects.map(p => ({ label: p.name || p.canonical, description: p.canonical, value: p.canonical })),
        { label: server.isLocal ? "Choose another folder…" : "Enter remote directory…", value: "other" },
      ])
      if (chosen !== "other") return chosen
    }
    return server.isLocal ? Workspace.PickDirectoryAsync({ title: "Choose destination folder" })
      : Dialog.PromptAsync({ title: "Remote directory", placeholder: "/path/to/project" })
  }

  /**
   * @param {Api} api
   * @param {ServerInfo} server
   * @param {boolean} [editing]
   */
  async function pickSession(api, server, editing) {
    /** @type {string | undefined} */
    let cursor
    while (true) {
      /** @type {{ data: { id: string, title?: string, location: { directory: string } }[], cursor: { next?: string } }} */
      const page = await api.request(server.key, "session?limit=30" + (cursor ? `&cursor=${ctx.services.Server.EncodeUri(cursor)}` : ""))
      const choice = await select(`${editing ? "Edit a session on" : "Import a copy of a session from"} ${server.name || server.key}`, [
        ...(Servers.List().length > 1 ? [{ value: "switch", label: editing ? "Switch server…" : "Switch source server…" }] : []),
        { value: "manual", label: "Enter session ID…" },
        ...page.data.map(s => ({ label: s.title || s.id, description: s.location.directory, value: s.id })),
        ...(page.data.length === 30 && page.cursor.next ? [{ value: "next", label: "Next page…" }] : []),
        ...(cursor ? [{ value: "first", label: "First page…" }] : []),
      ])
      if (!choice) return
      if (choice === "switch") {
        server = await pickServer(editing ? "Choose server" : "Choose source server") || server
        cursor = undefined
      } else if (choice === "next" || choice === "first") {
        cursor = choice === "next" ? page.cursor.next : undefined
      } else {
        const id = choice === "manual" ? await Dialog.PromptAsync({ title: editing ? "Session ID" : "Source session ID", placeholder: "ses_…" }) : choice
        return id?.trim() ? { kind: "session", sessionID: id.trim(), server: server.key } : undefined
      }
    }
  }

  function applyModel() {
    const session = Sessions.Routed()
    if (!apply || !session || session.id !== apply.sessionID || session.serverId !== apply.serverID || !Composer.Active()) return
    const model = apply.model
    apply = undefined
    Composer.SetModel(model.providerID, model.id, model.variant)
  }
  Sessions.RoutedChanged.Connect(applyModel)
  ctx.services.Models.Changed.Connect(applyModel)

  /**
   * @param {{ serverID: string, sessionID: string }} entry
   * @param {ModelRef} [model]
   */
  function open(entry, model) {
    if (model) {
      const next = { sessionID: entry.sessionID, serverID: entry.serverID, model }
      apply = next
      task.delay(15, () => { if (apply === next) apply = undefined })
    }
    if (!Tabs.Open({ server: entry.serverID, sessionId: entry.sessionID, focus: true })) {
      Toast.Error("Could not open session", entry.sessionID)
      return
    }
    applyModel()
  }

  /** @param {ServerInfo} server @param {string} id */
  const tabAt = ({ key }, id) => Tabs.List().findIndex(tab => tab.server === key && tab.sessionId === id)

  // The host closes a deleted session's tab, or keeps one with rows that are
  // gone. Either way, show the session as it is now where its tab was.
  /**
   * @param {ServerInfo} server
   * @param {string} id
   * @param {number} index
   */
  async function reopen(server, id, index) {
    await task.wait(0.25)
    const stale = Tabs.List()[tabAt(server, id)]
    if (stale) Tabs.Close(stale.id)
    open({ serverID: server.key, sessionID: id })
    // The event for the deletion can arrive late and close the new tab as well.
    for (let i = 0; i < 3; i++) {
      await task.wait(0.5)
      if (tabAt(server, id) >= 0) break
      open({ serverID: server.key, sessionID: id })
    }
    const tab = Tabs.List()[tabAt(server, id)]
    if (tab && index >= 0) Tabs.Move(tab.id, index + 1)
  }

  function progress(title = "Importing conversation…") {
    loading?.Dismiss()
    loading = Toast.Show({ title, variant: "loading", persistent: true, actions: [{ label: "Cancel", run: cancel }] })
  }

  /**
   * An edit that stopped halfway, for example because the app was closed.
   * @param {Api} api
   * @param {Job} job
   * @param {import("./transfer").Backup} backup
   * @returns {Promise<boolean>} Whether to show the list again.
   */
  async function unfinished(api, job, backup) {
    // The TUI records the server's addresses instead of its key.
    const ids = backup.serverID.split(", ")
    const server = Servers.List().find(s => ids.includes(s.key) || ids.includes(Servers.Endpoint(s.key)?.url.replace(/\/$/, "") ?? ""))
      || await pickServer(`Which server has "${backup.title}"?`)
    if (!server) return true
    const { exists, missing } = await api.survey(server, backup)
    const action = await select(backup.title, [
      ...(exists ? [{ value: "recover", label: missing ? "Keep the session and restore its missing subagents" : "Keep the session as it is now" }] : []),
      { value: exists ? "restore" : "recover", label: "Restore the original", description: exists ? "Replaces the session, including anything added since" : "Brings the session back as it was before the edit" },
      { value: "forget", label: "Dismiss", description: `Restores nothing. The backup is ${backup.path}` },
    ])
    api.check()
    if (!action) return false
    if (action === "forget") { await api.forget(backup.id); return true }
    const index = tabAt(server, backup.sessionID)
    job.editing = true
    progress("Restoring session…")
    /** @type {string[]} */
    let notes
    try {
      if (action === "restore") notes = await api.restore(server, backup)
      else notes = (await api.recover(server, backup)).notes
    } finally {
      if (job.sending) await settle(api, server, backup.sessionID, index)
    }
    Toast.Success("Recovered", backup.title)
    if (notes.length) await Dialog.AlertAsync({ title: "Recovery details", body: notes.join("\n\n") })
    return false
  }

  /**
   * Show a session again after its replacement, if it is there.
   * @param {Api} api
   * @param {ServerInfo} server
   * @param {string} id
   * @param {number} index
   */
  async function settle(api, server, id, index) {
    if (await api.request(server.key, api.sessionPath(id)).catch(() => null)) await reopen(server, id, index)
  }

  /**
   * @param {Api} api
   * @param {Job} job
   * @param {boolean} recovery
   */
  async function records(api, job, recovery) {
    const store = recovery ? api.pending : api.history
    while (true) {
      /** @type {(Entry & { phase?: string })[]} */
      const entries = store.Get()
      const backups = recovery ? await api.unfinished() : []
      if (!entries.length && !backups.length) {
        Toast.Info(recovery ? "Nothing to recover" : "No recent imports")
        return
      }
      const id = await select(recovery ? "Recover interrupted imports and edits" : "Recent imports", [
        ...backups.map(b => ({ value: b.id, label: b.title, description: `Interrupted edit · ${b.serverLabel || b.serverID} · ${new Date(b.created).toLocaleString()}` })),
        ...entries.map(e => ({
          value: e.operationID, label: Sessions.Get(e.sessionID, e.serverID)?.title || e.title,
          description: [e.serverLabel, e.phase, e.destination, `${e.count} messages`, e.source?.path || e.source?.sessionID].filter(Boolean).join(" · "),
        })),
      ])
      const backup = backups.find(b => b.id === id)
      if (backup) {
        if (await unfinished(api, job, backup)) continue
        return
      }
      const entry = entries.find(e => e.operationID === id)
      if (!entry) return
      const action = await select(entry.title, [
        { value: "open", label: recovery ? "Recover" : "Open" },
        ...(!recovery && ["file", "session"].includes(entry.source?.kind ?? "") ? [{ value: "repeat", label: "Import again" }] : []),
        { value: "remove", label: recovery ? "Forget recovery record" : "Remove from history" },
      ])
      api.check()
      if (action === "remove") { api.remove(store, entry); continue }
      if (action === "repeat") return entry
      if (!action) return
      serverFor(entry.serverID)
      if (recovery) {
        progress()
        /** @type {string[]} */
        const notes = []
        if (!await api.reconcile(/** @type {Pending} */ (entry), notes)) throw Error(`Import not found on ${entry.serverLabel}. The recovery record was retained.`)
        Toast.Success("Recovered", notes.join("\n") || `${entry.count} messages`)
      } else if (!await api.request(entry.serverID, api.sessionPath(entry.sessionID))) {
        throw Error(`Imported session ${entry.sessionID} no longer exists`)
      }
      open(entry)
      return
    }
  }

  /**
   * @param {Api} api
   * @param {Job} job
   * @param {ServerInfo} server
   * @param {string} id
   */
  async function edit(api, job, server, id) {
    const index = tabAt(server, id)
    job.editing = true
    progress("Reading session…")
    /** @type {Awaited<ReturnType<Api["edit"]>>} */
    let result
    try {
      result = await api.edit(server, id, async (input, destination) => {
        loading?.Dismiss()
        const edits = await review.open({ ...await api.rpc("inspect", input), notice: "Saves to this session. Excluded rows are removed. Tool edits are labeled and never re-run." }, undefined, destination, true)
        api.check()
        if (edits) progress("Saving session…")
        return edits
      })
    } finally {
      if (job.sending) await settle(api, server, id, index)
    }
    if (!result) return
    if (!job.sending) open({ serverID: server.key, sessionID: id })
    Toast.Success("Session saved", result.title)
    if (result.notes.length) await Dialog.AlertAsync({ title: "Edit details", body: result.notes.join("\n\n") })
  }

  /**
   * @param {Job} job
   * @param {string} raw
   * @param {string} mode
   */
  async function execute(job, raw, mode) {
    const api = transfer(ctx, job)
    const session = Sessions.Routed()
    const current = session?.serverId || Servers.Current() || "local"
    const directory = session?.directory || (Composer.Active() && Composer.Directory())
    const live = Composer.Model()
    const model = live ? { providerID: live.providerId, id: live.modelId, ...(live.variant ? { variant: live.variant } : {}) } : undefined
    if (model) prefs.Set({ ...prefs.Get(), [current]: model })
    /** @type {{ kind: string, value?: string, title?: string }} */
    const args = raw ? await api.rpc("args", { raw }) : { kind: mode || "pick" }
    /** @type {string | null} */
    let kind = args.kind
    /** @type {Source | null | undefined} */
    let source
    /** @type {Entry | undefined} */
    let repeat
    if (kind === "pick" || kind === "server") {
      kind = await select("Relay  /  Import Center", [
        { label: "Open a conversation file", description: "OpenCode, Claude Code, Codex, Oh My Pi, ChatGPT or Markdown", value: "picker" },
        { label: "Paste a transcript", description: "Review JSON, JSONL or Markdown before importing", value: "paste" },
        { label: session ? "Edit current session" : "Edit a session", description: "Change its messages and tool results in place", value: "edit" },
        { label: "Browse sessions", description: "Import a copy of a session from a connected server", value: "session" },
        { label: "Enter a local file path", value: "path" },
        ...(api.history.Get().length ? [{ label: "Recent imports", value: "history" }] : []),
        ...(api.pending.Get().length || (await api.unfinished().catch(() => [])).length ? [{ label: "Recover interrupted import", description: "Also restores a session whose edit was interrupted", value: "recover" }] : []),
      ])
      if (!kind) return
    }
    if (kind === "history" || kind === "recover") {
      repeat = await records(api, job, kind === "recover")
      if (!repeat?.source) return
      source = { ...repeat.source }
    }
    if (kind === "edit") {
      const target = session ? { server: current, sessionID: session.id } : await pickSession(api, serverFor(current), true)
      if (target) await edit(api, job, serverFor(target.server), target.sessionID)
      return
    }
    const server = (mode === "server" || (!session && Servers.List().length > 1))
      ? await pickServer("Choose destination server") : serverFor(current)
    if (!server) return
    const same = server.key === current
    if (kind === "picker" || kind === "path" || kind === "file") {
      const path = kind === "picker" ? (await Workspace.PickFileAsync({ title: "Import conversation", extensions: ["json", "jsonl", "md", "markdown"] }))?.[0]
        : kind === "path" ? await Dialog.PromptAsync({ title: "Local transcript file", initial: lastPath }) : args.value
      if (!path) return
      lastPath = path
      source = { kind: "file", path }
    } else if (kind === "paste") {
      title.SetText(args.title || "")
      source = await new Promise(resolve => {
        finishPaste = resolve
        Dialog.Open("paste")
        content.Focus()
      })
      args.title = title.Text().trim() || undefined
    } else if (kind === "session") {
      source = args.value ? { kind: "session", sessionID: args.value, server: server.key } : await pickSession(api, server)
    }
    if (!source) return
    api.check()
    const target = (mode !== "server" && same && directory) || (repeat?.serverID === server.key && repeat.destination) || await directoryFor(api, server)
    if (!target) return
    progress()
    let selected = model
    if (!selected && same && session) selected = (await api.request(current, api.sessionPath(session.id)))?.model
    const inferred = !same || !session || !selected
    selected ??= prefs.Get()[server.key]
    if (!selected) selected = (await api.request(server.key, "session?limit=10")).data.find((/** @type {{ model?: ModelRef }} */ s) => s.model)?.model
    const result = await api.run(server, target, source, args.title, {
      agent: (same && session?.agent) || (typeof ctx.options.defaultAgent === "string" ? ctx.options.defaultAgent : undefined),
      model: selected, inferred,
    }, async (input, destination) => {
      loading?.Dismiss()
      loading = undefined
      let preview = await api.rpc("inspect", input)
      if (preview.titles) {
        const chosen = await select("ChatGPT  /  Choose a conversation", preview.titles.map((/** @type {string} */ label, /** @type {number} */ i) => ({ label, value: String(i) })))
        if (!chosen) return
        input.choice = Number(chosen)
        preview = await api.rpc("inspect", input)
      }
      api.check()
      const edits = await review.open(preview, args.title, destination)
      if (!edits) return
      api.check()
      progress()
      return edits
    })
    if (!result) return
    const { entry, notes, model: imported } = result
    if (kind === "paste") content.SetText("")
    if (job.cancelled) {
      Toast.Show({ title: "Import completed before cancellation", description: entry.title, actions: [{ label: "Open session", run: () => open(entry, imported) }] })
    } else {
      open(entry, imported)
      Toast.Success("Imported", `${entry.count} messages`)
    }
    if (notes.length) await Dialog.AlertAsync({ title: "Import details", body: notes.join("\n\n") })
  }

  async function run(raw = "", mode = "pick") {
    if (active) return
    /** @type {Job} */
    const job = { cancelled: false, sending: false }
    active = job
    changed.Fire()
    try { await execute(job, raw, mode) }
    catch (error) {
      if (!job.cancelled || job.sending) Toast.Error(job.editing ? "Edit failed" : "Import failed",
        (error instanceof Error ? error.message : String(error)) + (job.sending && !job.editing ? "\nUse /import recover to check the saved request." : ""))
    } finally {
      if (job.cancelled && !job.sending) Toast.Info(job.editing ? "Edit cancelled" : "Import cancelled")
      loading?.Dismiss()
      loading = active = undefined
      changed.Fire()
    }
  }

  ctx.AddCommand({ id: "import", title: "Import conversation", group: "Import", slash: { name: "import", arguments: true }, run: input => run(input) })
  ctx.AddCommand({ id: "edit", title: "Relay: Edit session", group: "Import", slash: { name: "import-edit" }, run: () => run("", "edit") })
  for (const [id, label, mode] of [
    ["import-file", "Import conversation from file", "picker"],
    ["import-paste", "Import conversation from paste", "paste"],
    ["import-session", "Import a copy of a session", "session"],
    ["import-to-server", "Import conversation to server…", "server"],
    ["history", "Recent imports", "history"],
    ["recover", "Recover interrupted import", "recover"],
  ]) ctx.AddCommand({ id, title: label, group: "Import", run: () => run("", mode) })
  ctx.AddCommand({
    id: "cancel", title: "Cancel import or edit", group: "Import", slash: { name: "import-cancel" },
    enabled: () => { changed.Version(); return !!active }, run: cancel,
  })
  ctx.AddSlot({
    id: "location", at: "session.location.menu",
    render: view => view.Memo("location", 1, () =>
      ui.button({ text: "Import conversation…", onPress: view.Handler(() => run()) })),
  })

  const windowID = System.RandomId()
  const focused = Store.Memory("focused", windowID)
  ctx.FocusChanged.Connect(value => { if (value) focused.Set(windowID) })
  Store.Memory("menu", 0).Changed.Connect(() => { if (focused.Get() === windowID) return run() })
})
