import { test, expect } from "bun:test"
import { editedCopy, review, parseDocument } from "../src"
import { nativeFixture, destination } from "./fixtures"
import { prepareImport } from "../src/transfer"

test("insert in order, edit saved updates and keep native tool blocks together", () => {
  const data = nativeFixture()
  data.messages.unshift({ type: "system", id: "msg_sys", time: { created: 990 }, text: "Old update" },
    { type: "synthetic", id: "msg_auto", time: { created: 995 }, text: "Automation" })
  const source = parseDocument(JSON.stringify(data))
  const copy = editedCopy(source, { 0: "Corrected", 1: "Updated automation" }, [
    { at: 0, role: "system", content: "Opening" }, { at: 3, role: "assistant", content: "First" },
    { at: 3, role: "user", content: "Second" }, { at: 5, role: "user", content: "End" },
  ])
  expect(review(copy).messages.map(row => row.content)).toEqual(["Opening", "Corrected", "Updated automation", "Inspect the file", "First", "Second", "Inspection result", "hello", "End"])
  expect(review(source).messages[0]?.content).toBe("Old update")
  expect(() => editedCopy(source, {}, [{ at: 4, role: "user", content: "Split" }])).toThrow("entire assistant")
  expect(() => editedCopy(source, {}, [{ at: 0, role: "user", content: " " }])).toThrow("message text")
  const flat = editedCopy(source, { 2: null }, [{ at: 1, role: "user", content: "Added" }])
  expect(review(flat).messages[0]?.content).toContain("[Historical system update]")
  expect(review(flat).messages[1]?.content).toBe("Added")
})

test("portable insertions do not move edits or introduce system roles", () => {
  const doc = parseDocument("## User\nHello\n\n## Assistant\nHey")
  const copy = editedCopy(doc, { 1: "Bye" }, [{ at: 1, role: "user", content: "More" }])
  expect(review(copy).messages.slice(1).map(m => m.content)).toEqual(["More", "Bye"])
  expect(() => editedCopy(doc, {}, [{ at: 0, role: "system", content: "Unsupported" }])).toThrow("valid position")
})

test("a precise tool edit preserves other output blocks, attachments and call IDs; stale summaries stop bounding context", () => {
  const data = nativeFixture()
  const msg = data.messages[1]!
  if (msg.type !== "assistant") throw Error()
  const part = msg.content[1]!
  if (part.type !== "tool" || part.state.status !== "completed") throw Error()
  part.state.content.push({ type: "text", text: "Second block" })
  const source = parseDocument(JSON.stringify(data))
  const copy = editedCopy(source, { 3: "Changed" })
  const result = prepareImport(copy, destination)
  expect(result.data.messages[0]).toMatchObject({ files: [{ name: "note.txt" }] })
  expect(result.data.messages[1]).toMatchObject({ content: [
    { type: "text", text: "Inspection result" },
    { id: "call_source", state: { content: [{ text: "hello" }, { text: expect.stringContaining("Changed") }] } },
  ] })
  expect(result.data.messages[2]).toMatchObject({ type: "compaction", status: "failed" })
  expect(review(source).messages[3]?.content).toBe("Second block")
  expect(() => editedCopy(source, { 4: "Injected" })).toThrow("existing review row")
  expect(() => editedCopy(source, { "1.0": "Injected" })).toThrow("existing review row")
})

test("errors and shell output are editable but commands, inputs, file records and undone tails are not", () => {
  const data = nativeFixture()
  const msg = data.messages[1]!
  if (msg.type !== "assistant") throw Error()
  const part = msg.content[1]!
  if (part.type !== "tool") throw Error()
  part.state = { status: "error", input: {}, error: { type: "test", message: "Failure" } }
  data.messages.push({ type: "shell", id: "msg_shell", shellID: "sh_test", time: { created: 2001, completed: 2002 }, command: "echo test", exit: 0, status: "exited", output: { output: "test", size: 4, cursor: 4, truncated: false } })
  const doc = parseDocument(JSON.stringify(data))
  expect(review(doc).messages.map(row => row.tool)).toEqual([undefined, undefined, "read error", "shell"])
  const copy = editedCopy(doc, { 2: "Edited failure", 3: "Edited output" })
  expect(copy.data.messages.at(-1)).toMatchObject({ command: "echo test", output: { output: expect.stringContaining("Edited output") } })
  expect(review(copy).messages[2]?.content).toContain("Edited failure")
  data.info.revert = { messageID: "msg_answer" }
  expect(review(parseDocument(JSON.stringify(data))).messages).toHaveLength(1)
})
