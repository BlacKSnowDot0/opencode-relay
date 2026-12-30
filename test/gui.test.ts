import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import Ajv from "ajv"
import addFormats from "ajv-formats"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { desktop, opencode } from "./desktop-host"
import pkg from "../package.json"

test("review navigates virtual turns, compares edits, narrows a range and clears the draft", async () => {
  const h = desktop("gui")
  const review = h.load("./review")(h.ctx)
  const [title, body, find] = h.editors.slice(-4)
  const render = () => h.dialogs.review.render({ Memo: (_: string, __: string, fn: Function) => fn(), Handler: (fn: Function) => fn })
  const nodes = (root: any): any[] => [root, ...(Array.isArray(root.children) ? root.children.flatMap(nodes) : [])]
  const button = (text: string) => nodes(render()).find(n => n.props.text === text).props
  const messages = ["A", "B", "C", "D"].map(content => ({ role: "user", content }))
  const result = review.open({ format: "native", messages }, "Example", "Local · Test")
  title.SetText("Revised")
  nodes(render()).find(n => n.props.renderRow).props.renderRow(1).props.onPress()
  expect(body.Text()).toBe("B")
  body.SetText("New B")
  button("Compare").onPress()
  expect(nodes(render()).find(n => n.props.readOnly).props.editor.Text()).toBe("B")
  button("Keep from here").onPress()
  find.SetText("C")
  button("Find next").onPress()
  expect(body.Text()).toBe("C")
  button("Keep through here").onPress()
  button("Save text-only copy").onPress()
  expect(await result).toEqual({ title: "Revised", changes: { 0: null, 1: "New B", 3: null } })
  expect(body.Text()).toBe("")
  expect(messages[1]?.content).toBe("B")
})

test("Desktop jumps to a mid-chat row, edits a named result and keeps later turns", async () => {
  const h = desktop("gui")
  const review = h.load("./review")(h.ctx)
  const [, body, find] = h.editors.slice(-4)
  const nodes = (root: any): any[] => [root, ...(Array.isArray(root.children) ? root.children.flatMap(nodes) : [])]
  const click = (text: string) => {
    const root = h.dialogs.review.render({ Memo: (_: string, __: string, fn: Function) => fn(), Handler: (fn: Function) => fn })
    nodes(root).find(n => n.props.text === text).props.onPress()
  }
  const messages = Array.from({ length: 30 }, (_, i) => i === 9
    ? { role: "tool", tool: "read", content: "$19" }
    : { role: "user", content: `Message ${i + 1}` })
  const result = review.open({ format: "native", messages }, "Pricing", "Local")
  find.SetText("#9")
  click("Find next")
  expect(body.Text()).toBe("Message 9")
  body.SetText("Launch")
  find.SetText("read")
  click("Find next")
  expect(body.Text()).toBe("$19")
  click("Compare")
  body.SetText("$29")
  find.SetText("#30")
  click("Find next")
  expect(body.Text()).toBe("Message 30")
  click("Save edited copy")
  expect(await result).toEqual({ title: "Pricing", changes: { 8: "Launch", 9: "$29" } })
})

test("Desktop inserts, removes and edits saved system updates without changing source indices", async () => {
  const h = desktop("gui")
  const review = h.load("./review")(h.ctx)
  const body = h.editors.at(-3)
  const nodes = (root: any): any[] => [root, ...(Array.isArray(root.children) ? root.children.flatMap(nodes) : [])]
  const button = (text: string) => nodes(h.dialogs.review.render({ Memo: (_: string, __: string, fn: Function) => fn(), Handler: (fn: Function) => fn })).find(n => n.props.text === text).props
  const messages = [{ role: "user", content: "A" }, { role: "system", content: "B" }]
  const result = review.open({ format: "native", messages }, "Demo", "Local")
  button("Add after").onPress()
  button("System update").onPress()
  expect(button("Save edited copy").disabled).toBe(true)
  body.SetText("Inserted")
  button("Add before").onPress()
  button("User").onPress()
  button("Remove").onPress()
  expect(body.Text()).toBe("Inserted")
  button("Next").onPress()
  expect(body.Text()).toBe("B")
  body.SetText("Revised")
  button("Save edited copy").onPress()
  expect(await result).toEqual({ title: "Demo", changes: { 1: "Revised" }, additions: [{ at: 1, role: "system", content: "Inserted" }] })
  expect(messages).toHaveLength(2)
})

test("Desktop manifest validates against contract 1.23 and ships with server and TUI", () => {
  const manifest = Bun.TOML.parse(readFileSync(pkg.exports["./gui-experimental"], "utf8"))
  const schema = JSON.parse(readFileSync("node_modules/@opencode/plugin/gui-experimental/plugin.schema.json", "utf8"))
  expect(addFormats(new Ajv({ strict: false })).validate(schema, manifest)).toBe(true)
  expect(manifest).toMatchObject({ id: pkg.name, version: pkg.version, contract: "1.23", app: "app.js" })
  expect(pkg.files).toContain("gui")
  expect(pkg.exports["./server"].import).toBe("./dist/server.js")
  expect(pkg.exports["./tui"].import).toBe("./dist/tui.js")
})

test("Desktop commands, native menu, multiline paste cancellation and dismissal", async () => {
  const h = desktop("gui")
  expect(Object.keys(h.commands)).toHaveLength(9)
  expect(h.commands.edit.slash.name).toBe("import-edit")
  expect(h.commands.import.slash).toEqual({ name: "import", arguments: true })
  expect(h.commands.cancel.slash.name).toBe("import-cancel")
  expect(h.menu.import.menu).toBe("file")
  h.choices.push("history")
  await h.menu.import.run()
  expect(h.choices).toEqual([])
  const paste = h.commands["import-paste"].run()
  expect(h.commands.cancel.enabled()).toBe(true)
  const body = h.dialogs.paste.render({ Memo: (_: any, __: any, fn: Function) => fn(), Handler: (fn: Function) => fn })
  expect(body.children[3].props.multiline).toBe(true)
  h.commands.cancel.run()
  await paste
  expect(h.commands.cancel.enabled()).toBe(false)
  const next = h.commands["import-paste"].run()
  h.dialogs.paste.onDismiss()
  await next
  expect(h.errors).toEqual([])
})

test("text that the editor only normalized is not an edit", async () => {
  const h = desktop("gui")
  const review = h.load("./review")(h.ctx)
  const body = h.editors.at(-3)
  const set = body.SetText
  body.SetText = (text: string) => set(text.replaceAll("\r\n", "\n"))
  const messages = [{ role: "user", content: "A\r\nB" }, { role: "tool", tool: "read", content: "1\r\n2" }, { role: "user", content: "C" }]
  const result = review.open({ format: "native", messages }, undefined, "Local", true)
  const nodes = (root: any): any[] => [root, ...(Array.isArray(root.children) ? root.children.flatMap(nodes) : [])]
  const button = (text: string) => nodes(h.dialogs.review.render({ Memo: (_: string, __: string, fn: Function) => fn(), Handler: (fn: Function) => fn })).find(n => n.props.text === text).props
  button("Next").onPress()
  button("Next").onPress()
  expect(button("Save changes").disabled).toBe(true)
  body.SetText(" ")
  expect(button("Save changes").disabled).toBe(true)
  body.SetText("D")
  button("Save changes").onPress()
  expect(await result).toEqual({ title: undefined, changes: { 2: "D" } })
})

describe("editing in place", () => {
  let directory = "", previous: string | undefined
  beforeAll(async () => {
    previous = process.env.XDG_DATA_HOME
    process.env.XDG_DATA_HOME = directory = await mkdtemp(join(tmpdir(), "relay-gui-"))
  })
  afterAll(async () => {
    if (previous === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = previous
    await rm(directory, { recursive: true, force: true })
  })

  const usage = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  const session = (id: string, parentID?: string, extra = {}) => ({
    info: { id, ...(parentID ? { parentID } : {}), projectID: "project", location: { directory: "/project" }, title: `Title ${id}`, cost: 0, tokens: usage, time: { created: 1, updated: 2 }, ...extra },
    messages: [
      { id: `msg_${id}_1`, type: "user", text: `Question ${id}`, time: { created: 1 } },
      { id: `msg_${id}_2`, type: "assistant", agent: "build", model: { providerID: "p", id: "m" }, time: { created: 1, completed: 2 }, finish: "stop", content: [{ type: "text", text: `Answer ${id}` }] },
    ],
  })

  async function setup(options: { root?: object; onReview?: () => unknown; decide?: "cancel" | "title" | "exclude" } = {}) {
    const server = await opencode([session("ses_other"), session("ses_root", undefined, options.root), session("ses_child", "ses_root"), session("ses_grand", "ses_child")])
    const h = desktop("gui", { Server: { RequestAsync: server.RequestAsync, EncodeUri: encodeURIComponent } }, 1)
    const routed = { id: "ses_root", serverId: "local", directory: "/project", title: "Title ses_root" }
    h.host.Sessions.Routed = (() => routed) as any
    for (const sessionId of ["ses_other", "ses_root", "ses_last"]) h.host.Tabs.Open({ server: "local", sessionId })
    h.opened.length = 0
    const nodes = (root: any): any[] => [root, ...(Array.isArray(root.children) ? root.children.flatMap(nodes) : [])]
    const seen: string[] = []
    let refused = ""
    h.host.Dialog.Open = (async () => {
      const tree = () => nodes(h.dialogs.review.render({ Memo: (_: any, __: any, fn: Function) => fn(), Handler: (fn: Function) => fn }))
      seen.push(...tree().flatMap(n => typeof n.props === "string" ? [n.props] : []))
      await options.onReview?.()
      if (options.decide === "cancel") return h.dialogs.review.onDismiss()
      if (options.decide === "title") h.editors[2].SetText("Renamed")
      else if (options.decide === "exclude") tree().find(n => n.props.text === "Exclude").props.onPress()
      else h.editors[3].SetText("Edited question")
      tree().find(n => n.props.text === "Save changes").props.onPress()
    }) as any
    h.host.Toast.Error = ((...args: string[]) => { refused = args.join(": "); return h.errors.push(refused) }) as any
    const api = h.load("./transfer")(h.ctx, { cancelled: false, sending: false })
    const content = (id: string) => { const { info: { time, ...info }, messages } = structuredClone(server.sessions.get(id)); return { info, messages } }
    const originals = ["ses_other", "ses_root", "ses_child", "ses_grand"].map(content)
    const untouched = () => { expect(["ses_other", "ses_root", "ses_child", "ses_grand"].map(content)).toEqual(originals); expect(server.sessions.size).toBe(4) }
    // Requests that reached the server after the session was first deleted.
    const deleted = () => server.log.some(call => call.startsWith("DELETE"))
    return { ...h, server, api, seen, content, originals, untouched, deleted }
  }
  const drop = { ok: false, status: 0, error: "connection lost" }

  test("keeps the ID, the subagents, saved instructions and the tab, and adds no session or history", async () => {
    const t = await setup()
    t.server.instructions.ses_root = [{ key: "style", value: "brief" }]
    await t.commands.edit.run()
    expect(t.errors).toEqual([])
    expect(t.server.sessions.size).toBe(4)
    expect(t.server.sessions.get("ses_root").messages).toMatchObject([{ id: "msg_ses_root_1", text: "Edited question" }, t.originals[1]!.messages[1]])
    for (const [i, id] of [[0, "ses_other"], [2, "ses_child"], [3, "ses_grand"]] as const) expect(t.content(id)).toEqual(t.originals[i]!)
    expect(t.server.instructions.ses_root).toEqual([{ key: "style", value: "brief" }])
    expect(t.stores["history-v1"]).toEqual([])
    expect(t.stores["pending-v1"]).toEqual([])
    expect(t.tabs.map(tab => tab.sessionId)).toEqual(["ses_other", "ses_root", "ses_last"])
    expect(t.opened).toEqual([{ server: "local", sessionId: "ses_root", focus: true }])
    expect(t.toasts).toContain("Session saved")
    expect(await t.api.unfinished()).toEqual([])
    expect(t.seen.join()).toContain("Saves to this session")
    expect(t.seen.join()).not.toContain("copy")
  })

  test("excluding a row removes only that row", async () => {
    const t = await setup({ decide: "exclude" })
    await t.commands.edit.run()
    expect(t.errors).toEqual([])
    expect(t.content("ses_root").messages).toEqual(t.originals[1]!.messages.slice(1))
  })

  test("a new title alone never deletes anything, and cancelling changes nothing", async () => {
    const renamed = await setup({ decide: "title" })
    await renamed.commands.edit.run()
    expect(renamed.server.sessions.get("ses_root").info.title).toBe("Renamed")
    expect(renamed.deleted()).toBe(false)
    const cancelled = await setup({ decide: "cancel" })
    await cancelled.commands.edit.run()
    cancelled.untouched()
    expect(cancelled.deleted()).toBe(false)
  })

  test("stops when the session changed or started running during the review", async () => {
    const reply = { id: "msg_new", type: "user", text: "More", time: { created: 3 } }
    const changed = await setup({ onReview: () => { changed.server.sessions.get("ses_root").messages.push(reply) } })
    await changed.commands.edit.run()
    expect(changed.errors[0]).toContain("changed while you were editing")
    const busy = await setup({ onReview: () => { busy.server.active.ses_child = {} } })
    await busy.commands.edit.run()
    expect(busy.errors[0]).toContain("still running")
    // A message that arrives after the backup was written.
    const late = await setup()
    late.server.hooks.after = call => { if (call.endsWith("/backup-write")) late.server.sessions.get("ses_child").messages.push(reply) }
    await late.commands.edit.run()
    expect(late.errors[0]).toContain("changed while you were editing")
    for (const t of [changed, busy, late]) {
      expect(t.deleted()).toBe(false)
      expect(await t.api.unfinished()).toEqual([])
    }
    // Looking at the session is not a change.
    const viewed = await setup({ onReview: () => { viewed.server.sessions.get("ses_root").info.time.viewed = 9 } })
    await viewed.commands.edit.run()
    expect(viewed.errors).toEqual([])
  })

  test("refuses state that could not be put back", async () => {
    for (const [list, text] of [["ses_root/inbox", "queued messages"], ["ses_root/side", "/btw side threads"], ["ses_child/permission", 'subagent session "Title ses_child" is waiting'], ["ses_root/terminal", "open terminal"]] as const) {
      const t = await setup()
      t.server.lists[list] = [{ status: "running" }]
      await t.commands.edit.run()
      expect(t.errors[0]).toContain(text)
      expect(t.seen).toEqual([])
      t.untouched()
    }
    const undo = await setup({ root: { revert: { messageID: "msg_ses_root_2", files: [{ file: "a.ts", patch: "", additions: 1, deletions: 0, status: "modified" }] } } })
    await undo.commands.edit.run()
    expect(undo.errors[0]).toContain("undo that also changed files")
    const unsettled = await setup()
    unsettled.server.hooks.before = call => call.startsWith("GET session/ses_root/message") ? { ok: true, status: 200, json: { data: [{ id: "msg_lost", type: "assistant", content: [{ type: "text", text: "Half" }] }], cursor: {} } } : undefined
    await unsettled.commands.edit.run()
    expect(unsettled.errors[0]).toContain("never finished")
    expect(undo.deleted() || unsettled.deleted()).toBe(false)
  })

  test("a staged undo stays staged", async () => {
    const t = await setup({ root: { revert: { messageID: "msg_ses_root_2", files: [] } } })
    await t.commands.edit.run()
    expect(t.errors).toEqual([])
    expect(t.server.sessions.get("ses_root")).toMatchObject({ info: { revert: { messageID: "msg_ses_root_2" } }, messages: [{ text: "Edited question" }, { id: "msg_ses_root_2" }] })
  })

  test("nothing is deleted without a verified backup or when the server would refuse the import", async () => {
    const full = await setup()
    full.server.hooks.before = call => call.endsWith("/backup-write") ? { ok: true, status: 200, json: { output: { error: "disk full" } } } : undefined
    await full.commands.edit.run()
    expect(full.errors[0]).toContain("disk full")
    const refused = await setup()
    refused.server.hooks.before = (call, body) => call.endsWith("session/import") && body.messages[0].text === "Edited question" ? { ok: false, status: 400, json: { _tag: "InvalidRequestError", message: "too new" } } : undefined
    await refused.commands.edit.run()
    expect(refused.errors[0]).toContain("too new")
    for (const t of [full, refused]) {
      t.untouched()
      expect(t.deleted()).toBe(false)
      expect(await t.api.unfinished()).toEqual([])
    }
  })

  test("puts the original back when the edited session or a subagent cannot be imported", async () => {
    for (const failing of ["ses_root", "ses_grand"]) {
      const t = await setup()
      let failed = false
      t.server.hooks.before = (call, body) => {
        if (failed || !t.deleted() || !call.endsWith("session/import") || body.info.id !== failing) return
        failed = true
        return { ok: false, status: 500, json: { message: "database is locked" } }
      }
      await t.commands.edit.run()
      expect(failed).toBe(true)
      expect(t.errors[0]).toContain("database is locked")
      expect(t.errors[0]).toContain("original session was restored")
      expect(t.errors[0]).not.toContain("saved request")
      t.untouched()
      expect(await t.api.unfinished()).toEqual([])
      expect(t.tabs.map(tab => tab.sessionId)).toEqual(["ses_other", "ses_root", "ses_last"])
    }
  })

  test("lost responses are reconciled", async () => {
    const t = await setup()
    const lost = new Set<string>()
    t.server.hooks.after = call => {
      const write = call.startsWith("DELETE") || (t.deleted() && /^(POST experimental|GET)/.test(call))
      if (!write || lost.has(call)) return
      lost.add(call)
      return drop
    }
    await t.commands.edit.run()
    expect(t.errors).toEqual([])
    expect(lost.size).toBeGreaterThan(5)
    expect(t.server.sessions.size).toBe(4)
    expect(t.content("ses_root").messages[0]).toMatchObject({ text: "Edited question" })
    expect(t.content("ses_grand")).toEqual(t.originals[3]!)
  })

  test("a cancel during the save lets it finish; one before it changes nothing", async () => {
    const during = await setup()
    during.server.hooks.before = call => { if (call.startsWith("DELETE")) during.commands.cancel.run() }
    await during.commands.edit.run()
    expect(during.errors).toEqual([])
    expect(during.toasts.join()).toContain("Finishing first")
    expect(during.server.sessions.size).toBe(4)
    expect(during.content("ses_root").messages[0]).toMatchObject({ text: "Edited question" })
    const before = await setup()
    before.server.hooks.after = call => { if (call.endsWith("/backup-write")) before.commands.cancel.run() }
    await before.commands.edit.run()
    before.untouched()
    expect(before.deleted()).toBe(false)
    expect(before.toasts).toContain("Edit cancelled")
    expect(await before.api.unfinished()).toEqual([])
  })

  test("keeps the backup when restoring fails too, and recovery brings everything back", async () => {
    const t = await setup()
    t.server.hooks.before = call => t.deleted() && call.endsWith("session/import") ? { ok: false, status: 500, json: { message: "disk full" } } : undefined
    await t.commands.edit.run()
    const [backup] = await t.api.unfinished()
    expect(t.errors[0]).toContain(backup.path)
    expect(t.errors[0]).toContain("/import recover")
    expect(existsSync(backup.path)).toBe(true)
    expect([...t.server.sessions.keys()]).toEqual(["ses_other"])
    t.server.hooks.before = undefined
    // The Import Center offers it even though no import is pending.
    let offered: string[] = []
    const answers = ["recover", backup.id, "recover"]
    t.host.Dialog.SelectAsync = (async (spec: any) => { offered.push(...spec.options.map((o: any) => o.label)); return answers.shift() }) as any
    await t.commands.import.run()
    expect(offered).toContain("Recover interrupted import")
    expect(offered).toContain("Restore the original")
    t.untouched()
    expect(await t.api.unfinished()).toEqual([])
    expect(t.opened.at(-1)).toMatchObject({ sessionId: "ses_root" })
  })

  test("an edit interrupted after its session was saved can be kept or undone", async () => {
    for (const action of ["recover", "restore"]) {
      const t = await setup()
      const saved = await t.api.rpc("backup-write", { sessions: ["ses_root", "ses_child", "ses_grand"].map(id => t.server.sessions.get(id)), serverID: "local", serverLabel: "Local", extras: {} })
      t.server.sessions.delete("ses_child")
      t.server.sessions.delete("ses_grand")
      t.server.sessions.get("ses_root").messages[0].text = "First edit"
      // A second edit would back up the incomplete session over the original.
      await t.commands.edit.run()
      expect(t.errors.shift()).toContain("earlier edit of this session did not finish")
      t.choices.push(saved.id, action)
      await t.commands.recover.run()
      expect(t.errors).toEqual([])
      if (action === "restore") t.untouched()
      else {
        expect(t.content("ses_root").messages[0].text).toBe("First edit")
        expect([t.content("ses_child"), t.content("ses_grand")]).toEqual(t.originals.slice(2))
      }
      expect(await t.api.unfinished()).toEqual([])
    }
  })

  test("only OpenCode 2.7.0 and later 2.x releases and development builds are accepted", async () => {
    for (const [version, ok] of [["2.6.9", false], ["2.0.7", false], ["3.0.0", false], ["2.7.0", true], ["v2.10.1", true], ["0.0.0-dev-202612", true]] as const) {
      const t = await setup()
      t.server.hooks.before = call => call === "GET info" ? { ok: true, status: 200, json: { version } } : undefined
      await t.commands.edit.run()
      if (ok) expect(t.errors).toEqual([])
      else {
        expect(t.errors[0]).toContain(`needs OpenCode 2.7.0 or a later 2.x release, but Local runs ${version}`)
        t.untouched()
      }
    }
  })
})
