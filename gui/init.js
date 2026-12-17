const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const transfer = require("./transfer")

module.exports = plugin.defineWindow(ctx => {
  const { Dialog, Sessions, Servers, Composer, Workspace, Toast, Tabs, Store, System } = ctx.services
  const prefs = Store.Value("prefs", {})
  const changed = ctx.CreateSignal()
  const title = ctx.CreateEditor()
  const content = ctx.CreateEditor()
  const review = require("./review")(ctx)
  let active, loading, finishPaste, lastPath = "", apply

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
    if (active.sending) Toast.Info("Checking whether the import completed…")
  }
  ctx.Disposing.Connect(cancel)

  function serverFor(key) {
    const server = Servers.List().find(s => s.key === key)
    if (!server) throw Error(`Server ${key} is not connected`)
    return server
  }

  function select(title, options) {
    return Dialog.SelectAsync({ title, options, placeholder: "Filter…" })
  }

  async function pickServer(title) {
    const key = await select(title, Servers.List().map(s => ({
      value: s.key, label: s.name || s.key, description: `${s.isLocal ? "Local" : "Remote"} · ${s.state}`,
    })))
    return key && serverFor(key)
  }

  async function directoryFor(api, server) {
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

  async function pickSession(api, server) {
    let cursor
    while (true) {
      const page = await api.request(server.key, "session?limit=30" + (cursor ? `&cursor=${ctx.services.Server.EncodeUri(cursor)}` : ""))
      const choice = await select(`Import a session from ${server.name}`, [
        ...(Servers.List().length > 1 ? [{ value: "switch", label: "Switch source server…" }] : []),
        { value: "manual", label: "Enter session ID…" },
        ...page.data.map(s => ({ label: s.title || s.id, description: s.location.directory, value: s.id })),
        ...(page.cursor.next ? [{ value: "next", label: "Next page…" }] : []),
        ...(cursor ? [{ value: "first", label: "First page…" }] : []),
      ])
      if (!choice) return
      if (choice === "switch") {
        server = await pickServer("Choose source server") || server
        cursor = undefined
      } else if (choice === "next" || choice === "first") {
        cursor = choice === "next" ? page.cursor.next : undefined
      } else {
        const id = choice === "manual" ? await Dialog.PromptAsync({ title: "Source session ID", placeholder: "ses_…" }) : choice
        return id?.trim() && { kind: "session", sessionID: id.trim(), server: server.key }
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

  function open(entry, model = undefined) {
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

  function progress() {
    loading = Toast.Show({ title: "Importing conversation…", variant: "loading", persistent: true, actions: [{ label: "Cancel", run: cancel }] })
  }

  async function records(api, recovery) {
    const store = recovery ? api.pending : api.history
    while (true) {
      const entries = store.Get()
      if (!entries.length) {
        Toast.Info(recovery ? "No pending imports" : "No recent imports")
        return
      }
      const id = await select(recovery ? "Recover interrupted imports" : "Recent imports", entries.map(e => ({
        value: e.operationID, label: Sessions.Get(e.sessionID, e.serverID)?.title || e.title,
        description: [e.serverLabel, e.phase, e.destination, `${e.count} messages`, e.source?.path || e.source?.sessionID].filter(Boolean).join(" · "),
      })))
      const entry = entries.find(e => e.operationID === id)
      if (!entry) return
      const action = await select(entry.title, [
        { value: "open", label: recovery ? "Recover" : "Open" },
        ...(!recovery && ["file", "session"].includes(entry.source?.kind) ? [{ value: "repeat", label: "Import again" }] : []),
        { value: "remove", label: recovery ? "Forget recovery record" : "Remove from history" },
      ])
      api.check()
      if (action === "remove") { api.remove(store, entry); continue }
      if (action === "repeat") return entry
      if (!action) return
      serverFor(entry.serverID)
      if (recovery) {
        progress()
        const notes = []
        if (!await api.reconcile(entry, notes)) throw Error(`Import not found on ${entry.serverLabel}. The recovery record was retained.`)
        Toast.Success("Recovered", notes.join("\n") || `${entry.count} messages`)
      } else if (!await api.request(entry.serverID, api.sessionPath(entry.sessionID))) {
        throw Error(`Imported session ${entry.sessionID} no longer exists`)
      }
      open(entry)
      return
    }
  }

  async function execute(job, raw, mode) {
    const api = transfer(ctx, job)
    const session = Sessions.Routed()
    const current = session?.serverId || Servers.Current() || "local"
    const directory = session?.directory || (Composer.Active() && Composer.Directory())
    const live = Composer.Model()
    const model = live && { providerID: live.providerId, id: live.modelId, ...(live.variant ? { variant: live.variant } : {}) }
    if (model) prefs.Set({ ...prefs.Get(), [current]: model })
    const args = raw ? await api.rpc("args", { raw }) : { kind: mode || "pick" }
    let kind = args.kind, source, repeat
    if (kind === "pick" || kind === "server") {
      kind = await select("Relay  /  Import Center", [
        { label: "Open a conversation file", description: "OpenCode, Claude Code, Codex, Oh My Pi, ChatGPT or Markdown", value: "picker" },
        { label: "Paste a transcript", description: "Review JSON, JSONL or Markdown before importing", value: "paste" },
        ...(session ? [{ label: "Edit current session", description: "Save a new copy and keep the original", value: "edit" }] : []),
        { label: "Browse sessions", description: "Copy or edit a session from a connected server", value: "session" },
        { label: "Enter a local file path", value: "path" },
        ...(api.history.Get().length ? [{ label: "Recent imports", value: "history" }] : []),
        ...(api.pending.Get().length ? [{ label: "Recover interrupted import", value: "recover" }] : []),
      ])
      if (!kind) return
    }
    if (kind === "history" || kind === "recover") {
      repeat = await records(api, kind === "recover")
      if (!repeat) return
      source = { ...repeat.source }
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
    } else if (kind === "edit" && session) {
      source = { kind: "session", sessionID: session.id, server: current }
    } else if (kind === "session" || kind === "edit") {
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
    if (!selected) selected = (await api.request(server.key, "session?limit=10")).data.find(s => s.model)?.model
    const result = await api.run(server, target, source, args.title, {
      agent: (same && session?.agent) || (typeof ctx.options.defaultAgent === "string" ? ctx.options.defaultAgent : undefined),
      model: selected, inferred,
    }, async (input, destination) => {
      loading?.Dismiss()
      loading = undefined
      let preview = await api.rpc("inspect", input)
      if (preview.titles) {
        const chosen = await select("ChatGPT  /  Choose a conversation", preview.titles.map((label, i) => ({ label, value: String(i) })))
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
    const job = { cancelled: false, sending: false }
    active = job
    changed.Fire()
    try { await execute(job, raw, mode) }
    catch (error) {
      if (!job.cancelled || job.sending) Toast.Error("Import failed", String(error.message || error) + (job.sending ? "\nUse /import recover to check the saved request." : ""))
    } finally {
      if (job.cancelled && !job.sending) Toast.Info("Import cancelled")
      loading?.Dismiss()
      loading = active = undefined
      changed.Fire()
    }
  }

  ctx.AddCommand({ id: "import", title: "Import conversation", group: "Import", slash: { name: "import", arguments: true }, run: input => run(input) })
  ctx.AddCommand({ id: "edit", title: "Relay: Edit session as a copy", group: "Import", slash: { name: "import-edit" }, run: () => run("", "edit") })
  for (const [id, label, mode] of [
    ["import-file", "Import conversation from file", "picker"],
    ["import-paste", "Import conversation from paste", "paste"],
    ["import-session", "Import existing session", "session"],
    ["import-to-server", "Import conversation to server…", "server"],
    ["history", "Recent imports", "history"],
    ["recover", "Recover interrupted import", "recover"],
  ]) ctx.AddCommand({ id, title: label, group: "Import", run: () => run("", mode) })
  ctx.AddCommand({
    id: "cancel", title: "Cancel import", group: "Import", slash: { name: "import-cancel" },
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
