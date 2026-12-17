import { expect, test } from "bun:test"
import Ajv from "ajv"
import addFormats from "ajv-formats"
import { readFileSync } from "node:fs"
import { desktop } from "./desktop-host"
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

test("Desktop manifest validates against contract 1.21 and ships with server and TUI", () => {
  const manifest = Bun.TOML.parse(readFileSync(pkg.exports["./gui-experimental"], "utf8"))
  const schema = JSON.parse(readFileSync("node_modules/@opencode/plugin/gui-experimental/plugin.schema.json", "utf8"))
  expect(addFormats(new Ajv({ strict: false })).validate(schema, manifest)).toBe(true)
  expect(manifest).toMatchObject({ id: pkg.name, version: pkg.version, contract: "1.21", app: "app.js" })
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
