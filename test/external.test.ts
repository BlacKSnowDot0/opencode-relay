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

test("Claude Code follows the latest branch after a rewind and joins parallel blocks and compacted history", () => {
  const user = (uuid: string, parentUuid: string | null, content: unknown, extra = {}) => ({ type: "user", uuid, parentUuid, message: { role: "user", content }, ...extra })
  const assistant = (uuid: string, parentUuid: string | null, id: string, part: unknown, extra = {}) => ({ type: "assistant", uuid, parentUuid, message: { id, role: "assistant", content: [part] }, ...extra })
  const text = (value: string) => ({ type: "text", text: value })
  const contents = (...rows: unknown[]) => review(parseDocument(lines(...rows), "a.jsonl")).messages.map(m => m.content)
  const start = [user("a", null, "Question"), assistant("b", "a", "m1", text("Old answer")), user("c", "b", "Old follow-up"), assistant("d", "c", "m2", text("Abandoned"))]
  expect(contents(...start, user("e", "b", "New follow-up"), assistant("f", "e", "m3", text("Kept")))).toEqual(["Question", "Old answer", "New follow-up", "Kept"])
  // Parallel tool calls leave sibling blocks of one message off the parent chain.
  expect(contents(
    user("a", null, "Question"), assistant("b", "a", "m1", { type: "tool_use", id: "t1" }), assistant("c", "b", "m1", text("Beside the calls")),
    user("r", "b", [{ type: "tool_result", content: "Hidden" }]), assistant("d", "r", "m2", text("Done")),
  )).toEqual(["Question", "Beside the calls", "Done"])
  // The boundary cuts parentUuid; the summary repeats history that is still in the file.
  const boundary = { type: "system", subtype: "compact_boundary", uuid: "x", parentUuid: null, logicalParentUuid: "b" }
  const after = [user("s", "x", "Summary", { isCompactSummary: true }), user("n", "s", "Next")]
  expect(contents(start[0], start[1], boundary, ...after)).toEqual(["Question", "Old answer", "Next"])
  expect(contents(start[0], start[1], { ...boundary, logicalParentUuid: "gone" }, ...after)).toEqual(["Question", "Old answer", "Next"])
  expect(contents(boundary, ...after)).toEqual(["Summary", "Next"])
  // A row that is missing from the file must not hide what came before it.
  expect(contents(start[0], start[1], user("z", "gone", "Later"))).toEqual(["Question", "Old answer", "Later"])
  expect(() => contents(user("a", "b", "One"), assistant("b", "a", "m1", text("Two")))).toThrow("cyclic")
})

test("Claude Code never turns shell or slash-command output into a user turn", () => {
  const doc = parseDocument(lines(
    { type: "user", message: { role: "user", content: "Hello" } },
    { type: "user", message: { role: "user", content: "<local-command-stdout>Hidden</local-command-stdout>" } },
    { type: "user", message: { role: "user", content: "<bash-stdout>Hidden</bash-stdout><bash-stderr></bash-stderr>" } },
  ))
  expect(review(doc).messages.map(m => m.content)).toEqual(["Hello"])
})

test("Codex drops injected context and rolled-back turns", () => {
  const message = (role: string, ...text: string[]) => ({ type: "response_item", payload: { type: "message", role, content: text.map(text => ({ type: role === "user" ? "input_text" : "output_text", text })) } })
  const rollback = (num_turns: number) => ({ type: "event_msg", payload: { type: "thread_rolled_back", num_turns } })
  const contents = (...rows: unknown[]) => review(parseDocument(lines({ type: "session_meta", payload: {} }, ...rows))).messages.map(m => m.content)
  const context = message("user", "# AGENTS.md instructions for /repo\n\n<INSTRUCTIONS>\nBe brief\n</INSTRUCTIONS>", "<environment_context>\n  <cwd>/repo</cwd>\n</environment_context>")
  const chat = [message("user", "One"), message("assistant", "1"), message("user", "Two"), message("assistant", "2"), message("user", "<turn_aborted>\nstopped\n</turn_aborted>")]
  expect(contents(context, ...chat)).toEqual(["One", "1", "Two", "2"])
  expect(contents(context, ...chat, rollback(1), message("user", "Three"))).toEqual(["One", "1", "Three"])
  expect(contents(...chat, rollback(1), rollback(1), message("user", "Fresh"))).toEqual(["Fresh"])
  expect(contents(...chat, rollback(9), message("user", "Fresh"))).toEqual(["Fresh"])
  expect(contents(...chat, rollback(0))).toEqual(["One", "1", "Two", "2"])
  expect(contents(message("user", "Explain <environment_context> tags"))).toEqual(["Explain <environment_context> tags"])
})

test("ChatGPT voice transcriptions are part of the conversation", () => {
  const node = (parent: string | null, role: string, text: string) => ({ parent, message: { author: { role }, content: { content_type: "multimodal_text", parts: [
    { content_type: "audio_transcription", text, direction: role === "user" ? "in" : "out" }, { content_type: "real_time_user_audio_video_asset_pointer" },
  ] } } })
  const doc = parseDocument(JSON.stringify({ title: "Voice", current_node: "b", mapping: { a: node(null, "user", "Spoken"), b: node("a", "assistant", "Answer") } }))
  expect(review(doc).messages.map(m => m.content)).toEqual(["Spoken", "Answer"])
})

test("Oh My Pi and Pi titles survive renames, blank slots and nameless metadata", () => {
  const rest = [{ type: "message", id: "a", parentId: null, message: { role: "user", content: "Hi" } }]
  const title = (...rows: unknown[]) => review(parseDocument(lines(...rows))).title
  expect(title({ type: "title", title: "" }, { type: "session", title: "Header" }, ...rest)).toBe("Header")
  expect(title({ type: "session" }, ...rest, { type: "title_change", id: "b", parentId: "a", title: "Renamed" })).toBe("Renamed")
  expect(title({ type: "session" }, ...rest, { type: "session_info", id: "b", parentId: "a", name: "Pi name" })).toBe("Pi name")
  expect(title({ type: "title", title: "Slot" }, { type: "session" }, ...rest, { type: "session_info", id: "b", parentId: "a" })).toBe("Slot")
})

test("JSONL errors name the real line and accept Unicode line separators inside text", () => {
  expect(() => parseDocument("\n\n{}\n{", "a.jsonl")).toThrow("line 4")
  const row = (text: string) => `{"type":"user","message":{"role":"user","content":"${text}"}}`
  expect(review(parseDocument(`${row("a\u2028b")}\n${row("c")}`)).messages.map(m => m.content)).toEqual(["a\u2028b", "c"])
})
