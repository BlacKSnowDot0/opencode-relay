const ui = require("@opencode/ui")
const labels = {
  native: "OpenCode", transcript: "Portable transcript", markdown: "Markdown",
  "claude-code": "Claude Code", codex: "Codex CLI", omp: "Oh My Pi", chatgpt: "ChatGPT",
}
const role = turn => turn.tool ? `Tool · ${turn.tool}` : turn.role === "system" ? "System update" : turn.role === "synthetic" ? "Synthetic update" : turn.role

/** @param {WindowContext} ctx */
module.exports = function review(ctx) {
  const dialog = ctx.services.Dialog
  const title = ctx.CreateEditor(), body = ctx.CreateEditor(), find = ctx.CreateEditor()
  const changed = ctx.CreateSignal(), original = ctx.CreateEditor()
  let draft, done

  function finish(save, close = true) {
    if (!done) return
    const resolve = done
    const result = save ? { title: title.Text().trim() || undefined, ...changes() } : null
    done = draft = undefined
    for (const field of [title, body, find, original]) field.SetText("")
    if (close) dialog.Close()
    resolve(result)
  }

  function changes() {
    const edits = {}
    const additions = []
    let at = 0
    draft.messages.forEach((turn, i) => {
      const content = i === draft.index ? body.Text() : draft.text[i]
      if (turn.added) {
        if (draft.keep[i]) additions.push({ at, role: turn.role, content })
        return
      }
      if (!draft.keep[i]) edits[at] = null
      else if (turn.content !== content) edits[at] = content
      at++
    })
    return { changes: Object.keys(edits).length ? edits : undefined, ...(additions.length ? { additions } : {}) }
  }

  function insert(kind) {
    const i = draft.insertAt
    if (draft.messages.length) draft.text[draft.index] = body.Text()
    draft.messages.splice(i, 0, { role: kind, content: "", added: true })
    draft.keep.splice(i, 0, true)
    draft.text.splice(i, 0, "")
    draft.insertAt = undefined
    draft.compare = false
    draft.index = -1
    jump(i)
    body.Focus()
  }

  function removeAdded() {
    const i = draft.index
    for (const list of [draft.messages, draft.keep, draft.text]) list.splice(i, 1)
    draft.index = -1
    draft.compare = false
    draft.insertAt = undefined
    if (draft.messages.length) jump(Math.min(i, draft.messages.length - 1))
    else { draft.index = 0; body.SetText(""); original.SetText(""); changed.Fire() }
  }

  function jump(i) {
    if (!draft || i < 0 || i >= draft.messages.length || draft.index === i) return
    if (draft.index >= 0) draft.text[draft.index] = body.Text()
    draft.insertAt = undefined
    draft.index = i
    original.SetText(draft.messages[i].content)
    body.SetText(draft.text[i] || "")
    changed.Fire()
  }

  function range(from, to) {
    draft.keep = draft.keep.map((included, i) => i >= from && i <= to && (included || i === draft.index))
    changed.Fire()
  }

  function search() {
    const needle = find.Text().toLowerCase().trim()
    const n = draft.messages.length
    if (/^#\d+$/.test(needle)) {
      const number = Number(needle.slice(1))
      if (number < 1 || number > n) return ctx.services.Toast.Info(`Choose a row between #1 and #${n}`)
      return jump(number - 1)
    }
    for (let step = 1; step <= n; step++) {
      const i = (draft.index + step) % n
      if (role(draft.messages[i]).toLowerCase().includes(needle) || (i === draft.index ? body.Text() : draft.text[i]).toLowerCase().includes(needle)) return jump(i)
    }
    ctx.services.Toast.Info("No matching turn")
  }

  ctx.AddDialog({
    id: "review", title: "Relay  /  Review conversation", size: "large",
    onDismiss: () => finish(false, false),
    render: view => view.Memo("review", `${changed.Version()}:${body.Version()}:${title.Version()}:${find.Version()}`, () => {
      if (!draft) return ui.text("")
      const { messages, keep, index, format, destination, notice } = draft
      const n = messages.length, selected = keep.filter(Boolean).length
      const turn = messages[index]
      const current = body.Text()
      let editedCount = 0, toolCount = 0, empty = false, excluded = false
      messages.forEach((message, i) => {
        const value = i === index ? current : draft.text[i]
        if (!keep[i] && !message.added) excluded = true
        if (keep[i] && message.added && !value.trim()) empty = true
        if (keep[i] && (message.added || message.content !== value)) {
          editedCount++
          if (message.tool) toolCount++
        }
      })
      const edited = excluded || editedCount > 0
      let before = index, after = n ? index + 1 : 0
      while (messages[before]?.continues) before--
      while (messages[after]?.continues) after++
      const addAt = i => { draft.insertAt = i; changed.Fire() }
      const button = (text, run, disabled = false) => ui.button({ text, size: "small", disabled, onPress: view.Handler(run) })
      const hint = text => ui.text(text, { color: "text-weak", size: 12 })
      return ui.col({ w: "full", h: "full", pad: 16, gap: 10 }, [
        ui.text(`${labels[format] || format}   →   ${destination}`, { weight: "medium", size: 12, truncate: true, help: destination }),
        ui.field({ editor: title, label: "Session title", dir: "auto", placeholder: "Session title", w: "full" }),
        ...(notice ? [hint(notice)] : []),
        ...(draft.insertAt !== undefined ? [ui.row({ gap: 6 }, [
          hint(`Insert at #${draft.insertAt + 1}`),
          button("User", () => insert("user")),
          button("Assistant", () => insert("assistant")),
          ...(format === "native" ? [button("System update", () => insert("system"))] : []),
          button("Back", () => addAt(undefined)),
        ])] : []),
        ...(n ? [
          ui.row({ gap: 6, w: "full" }, [
            button("Previous", () => jump(index - 1), index === 0),
            button("Next", () => jump(index + 1), index === n - 1),
            ui.field({ editor: find, placeholder: "Text, tool name or #row", grow: 1, onSubmit: view.Handler(search) }),
            button("Find next", search, !find.Text().trim()),
          ]),
          ui.row({ gap: 8 }, [
            ui.text(`${index + 1} / ${n}   ·   ${role(turn)}${!keep[index] ? "   ·   excluded" : turn.added ? "   ·   new" : body.Text() !== turn.content ? "   ·   edited" : ""}`, { truncate: true, shrink: true }),
            button("Add before", () => addAt(before)),
            button("Add after", () => addAt(after)),
            turn.added ? button("Remove", removeAdded) : button(keep[index] ? "Exclude" : "Include", () => { keep[index] = !keep[index]; changed.Fire() }),
            button("Reset text", () => body.SetText(turn.content), body.Text() === turn.content),
          ]),
          ui.row({ gap: 10, w: "full", grow: 1, minH: 100, align: "stretch" }, [
            draft.compare ? ui.field({ editor: original, label: "Original text", dir: "auto", multiline: true, readOnly: true, grow: 1, w: 0 })
              : ui.virtualList({
                w: "34%", count: n, estimatedRowHeight: 50, gap: 3, scrollToIndex: index,
                version: `${changed.Version()}:${body.Version()}`,
                renderRow: i => {
                  const text = i === index ? current : draft.text[i]
                  const state = !keep[i] ? "excluded" : messages[i].added ? "new" : text !== messages[i].content ? "edited" : ""
                  return ui.col({
                    pad: 7, gap: 3, w: "full", role: "button", cursor: "pointer",
                    ...(i === index ? { fill: "surface-1" } : {}),
                    onPress: view.Handler(() => jump(i)),
                  }, [
                    ui.text(`${i + 1}  ${role(messages[i])}${state ? " · " + state : ""}`, { size: 12, truncate: true, weight: i === index ? "bold" : "medium" }),
                    ui.text(text.slice(0, 90).replace(/\s+/g, " ") || "Empty turn", { size: 12, dir: "auto", truncate: true, color: "text-weak" }),
                  ])
                },
              }),
            ui.field({ editor: body, label: turn.tool ? "Saved tool output" : "Draft text", mono: !!turn.tool, dir: "auto", multiline: true, grow: 1, w: 0, placeholder: "Message text" }),
          ]),
          ui.row({ gap: 6 }, [
            button("Undo", () => body.Undo()),
            button("Redo", () => body.Redo()),
            button(draft.compare ? "Hide original" : "Compare", () => { draft.compare = !draft.compare; changed.Fire() }),
            ...(draft.compare ? [hint("Original on left · draft on right")] : []),
          ]),
          ui.row({ gap: 6 }, [
            button("Keep through here", () => range(0, index)),
            button("Keep from here", () => range(index, n - 1)),
            button("Include all", () => { keep.fill(true); changed.Fire() }, selected === n),
            hint(`${selected} of ${n} selected`),
          ]),
        ] : [button("Add message", () => addAt(0))]),
        ui.row({ gap: 8 }, [
          ui.button({ text: "Cancel", variant: "ghost", onPress: view.Handler(() => finish(false)) }),
          ui.button({
            variant: "primary",
            text: excluded && format === "native" ? "Save text-only copy" : edited ? "Save edited copy" : "Import copy",
            disabled: empty || (!!n && !selected), onPress: view.Handler(() => finish(true)),
          }),
          ...(empty ? [hint("Enter text in each new message")] : editedCount ? [hint(`${editedCount} edited${toolCount ? ` · ${toolCount} tool output${toolCount === 1 ? "" : "s"}` : ""}`)] : []),
        ]),
      ])
    }),
  })
  return {
    cancel: () => finish(false),
    open: (preview, name, destination) => new Promise(resolve => {
      draft = { ...preview, messages: preview.messages.slice(), destination, index: 0, keep: preview.messages.map(() => true), text: preview.messages.map(t => t.content) }
      title.SetText(name || preview.title || "")
      body.SetText(draft.text[0] || "")
      original.SetText(draft.text[0] || "")
      done = resolve
      changed.Fire()
      dialog.Open("review")
    }),
  }
}
