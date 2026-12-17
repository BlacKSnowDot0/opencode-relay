import { expect, test } from "bun:test"
import { parseDocument } from "../src/formats/detect"
import { ConversationChoice } from "../src/formats/external"
import { editedCopy, review } from "../src/review"
import { nativeFixture } from "./fixtures"

function lines(...rows: unknown[]) {
  return rows.map(row => JSON.stringify(row)).join("\r\n")
}

test("Oh My Pi follows the latest leaf and drops tool output and alternate branches", () => {
  const doc = parseDocument(lines(
    { type: "title", title: "Fix build" }, { type: "session", version: 3 },
    { type: "message", id: "a", parentId: null, message: { role: "user", content: "Question" } },
    { type: "message", id: "b", parentId: "a", message: { role: "assistant", content: "Old" } },
    { type: "message", id: "c", parentId: "a", message: { role: "toolResult", content: "Hidden" } },
    { type: "message", id: "d", parentId: "c", message: { role: "assistant", content: [{ type: "text", text: "New" }] } },
  ))
  expect(review(doc)).toMatchObject({ format: "omp", title: "Fix build", messages: [{ content: "Question" }, { content: "New" }] })
})

test("Claude Code excludes sidechains, tools, thinking and meta prompts", () => {
  const doc = parseDocument(lines(
    { type: "user", isMeta: true, message: { role: "user", content: "Hidden" } },
    { type: "user", message: { role: "user", content: "Hello" } },
    { type: "assistant", isSidechain: true, message: { role: "assistant", content: "Hidden" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "thinking", text: "Hidden" }, { type: "text", text: "Hi" }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", content: "Hidden" }] } },
  ))
  expect(doc.format).toBe("claude-code")
  expect(review(doc).messages.map(m => m.content)).toEqual(["Hello", "Hi"])
})

test("Codex imports response items once", () => {
  const doc = parseDocument(lines(
    { type: "session_meta", payload: {} },
    { type: "event_msg", payload: { type: "user_message", message: "Hi" } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Hi" }] } },
    { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello" }] } },
  ))
  expect(doc.format).toBe("codex")
  expect(review(doc).messages.map(m => m.content)).toEqual(["Hi", "Hello"])
})

test("ChatGPT archives require explicit selection and follow the active branch", () => {
  const message = { author: { role: "user" }, content: { content_type: "text", parts: ["Hello"] } }
  const chat = { title: "One", current_node: "a", mapping: { root: { parent: null }, a: { parent: "root", message }, b: { parent: "root", message } } }
  const text = JSON.stringify([chat, { ...chat, title: "Two" }])
  expect(() => parseDocument(text)).toThrow(ConversationChoice)
  const chosen = review(parseDocument(text, "", 1))
  expect(chosen.title).toBe("Two")
  expect(chosen.messages).toHaveLength(1)
  expect(() => parseDocument(JSON.stringify({ ...chat, mapping: { a: { parent: "a" } } }))).toThrow("cyclic")
})

test("bad lines and tool-only sessions fail before transfer", () => {
  expect(() => parseDocument("{}\n{", "a.jsonl")).toThrow("line 2")
  expect(() => parseDocument('{"type":"session_meta"}')).toThrow("No visible")
})

test("editing a native session never mutates or carries over hidden records", () => {
  const doc = parseDocument(JSON.stringify(nativeFixture()))
  const original = structuredClone(doc)
  const copy = editedCopy(doc, { 0: "New", 1: null, 2: null })
  expect(copy.data.messages).toEqual([{ role: "user", content: "New" }])
  expect(doc).toEqual(original)
  expect(() => editedCopy(doc, { 0: null, 1: null, 2: null })).toThrow("Keep")
})
