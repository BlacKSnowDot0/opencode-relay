import { expect, test } from "bun:test"
import type { SessionMessageInfo, SessionTransferData } from "@opencode/client"
import { parseTranscript, review } from "../src"
import { replaceHistory } from "../src/replace"
import { ascendingID } from "../src/transfer"
import { nativeFixture } from "./fixtures"

const model = { providerID: "fixture", id: "echo" }
const native = { fixture: { itemId: "item_1" } }
const user = (id: string, text: string, created = 1000): SessionMessageInfo => ({ id, type: "user", text, time: { created } })
const reply = (id: string, content: Extract<SessionMessageInfo, { type: "assistant" }>["content"], created = 1001): SessionMessageInfo =>
  ({ id, type: "assistant", agent: "build", model, time: { created, completed: created }, finish: content.some(part => part.type === "tool") ? "tool-calls" : "stop", native, content })
const tool = (id: string, ...texts: string[]) => ({ type: "tool" as const, id, name: "read", native, time: { created: 1, completed: 2 }, state: { status: "completed" as const, input: { path: "a" }, content: texts.map(text => ({ type: "text" as const, text })) as never } })
function session(messages: SessionMessageInfo[], info: Partial<SessionTransferData["info"]> = {}): SessionTransferData {
  return { ...nativeFixture(), info: { ...nativeFixture().info, ...info }, messages }
}
const texts = (data: SessionTransferData) => review({ format: "native", data }).messages.map(row => row.content)
const row = (data: SessionTransferData, content: string) => String(texts(data).indexOf(content))
const sorted = (data: SessionTransferData) => data.messages.every((message, i, all) => i === 0 || all[i - 1]!.id < message.id)

function chat() {
  const ids = Array.from({ length: 5 }, () => ascendingID("msg"))
  return session([
    user(ids[0]!, "First"),
    reply(ids[1]!, [{ type: "reasoning", text: "Think", native }, { type: "text", text: "Looking", native }, tool("call_a", "alpha"), tool("call_b", "beta", "gamma")]),
    reply(ids[2]!, [{ type: "reasoning", text: "Conclude", native }, { type: "text", text: "Answer", native }]),
    { id: ids[3]!, type: "idle", outcome: "succeeded", time: { created: 1002 } },
    user(ids[4]!, "Second"),
  ])
}

test("a text edit keeps the session, IDs and untouched messages exactly as they were", () => {
  const original = chat(), before = structuredClone(original)
  const { data, notes } = replaceHistory(original, { [row(original, "First")]: "Changed" })
  expect(original).toEqual(before)
  expect(data.info).toEqual(original.info)
  expect(data.messages.map(m => m.id)).toEqual(original.messages.map(m => m.id))
  expect(data.messages.slice(1)).toEqual(original.messages.slice(1))
  expect(data.messages[0]).toMatchObject({ text: "Changed", time: { created: 1000 } })
  expect(notes).toEqual([])
})

test("no changes return an identical session, and a title alone only renames it", () => {
  const original = chat()
  expect(replaceHistory(original).data).toEqual(original)
  expect(replaceHistory(original, { 0: "First" }).data).toEqual(original)
  expect(replaceHistory(original, {}, [], " Renamed ").data).toEqual({ ...original, info: { ...original.info, title: "Renamed" } })
  expect(() => replaceHistory(original, {}, [], " ")).toThrow("title")
})

test("an edited reply loses provider state and reasoning from its original text; other replies keep theirs", () => {
  const original = chat()
  const { data, notes } = replaceHistory(original, { [row(original, "Answer")]: "Better" })
  expect(data.messages[2]).toMatchObject({ content: [{ type: "text", text: "Better" }] })
  expect(JSON.stringify(data.messages[2])).not.toContain("item_1")
  expect(JSON.stringify(data.messages[2])).not.toContain("Conclude")
  expect(data.messages[1]).toEqual(original.messages[1]!)
  expect(notes.join()).toContain("Reasoning")
})

test("an edited tool result is labeled and leaves the call and its reasoning replayable", () => {
  const original = chat()
  const { data } = replaceHistory(original, { [row(original, "beta")]: "BETA" })
  const message = data.messages[1]!, source = original.messages[1]!
  if (message.type !== "assistant" || source.type !== "assistant") throw Error()
  expect(message.content.slice(0, 3)).toEqual(source.content.slice(0, 3))
  expect(message.content[3]).toMatchObject({ id: "call_b", native, state: { input: { path: "a" }, content: [{ text: expect.stringMatching(/edited historical output[^]*BETA/) }, { text: "gamma" }] } })
  expect(message.native).toBeUndefined()
})

test("a hosted tool in an edited reply becomes text", () => {
  const original = chat()
  const message = original.messages[1]!
  if (message.type !== "assistant") throw Error()
  Object.assign(message.content[2]!, { executed: true })
  const { data } = replaceHistory(original, { [row(original, "Looking")]: "Searching" })
  expect(data.messages[1]).toMatchObject({ content: [{ text: "Searching" }, { type: "text", text: expect.stringContaining("alpha") }, { type: "tool", id: "call_b" }] })
})

test("excluding rows removes only those parts, natively", () => {
  const original = chat()
  const one = replaceHistory(original, { [row(original, "beta")]: null }).data.messages[1]!
  expect(one).toMatchObject({ content: [{ type: "reasoning" }, { type: "text" }, { id: "call_a" }, { id: "call_b", state: { content: [{ text: "gamma" }] } }] })
  const call = replaceHistory(original, { [row(original, "beta")]: null, [row(original, "gamma")]: null }).data.messages[1]!
  expect(call).toMatchObject({ finish: "tool-calls", content: [{ type: "text", text: "Looking" }, { id: "call_a" }] })
  expect(JSON.stringify(call)).not.toContain("call_b")
  const calls = replaceHistory(original, Object.fromEntries(["alpha", "beta", "gamma"].map(text => [row(original, text), null]))).data.messages[1]!
  expect(calls).toMatchObject({ finish: "stop", content: [{ type: "text", text: "Looking" }] })
  const whole = replaceHistory(original, Object.fromEntries(["Looking", "alpha", "beta", "gamma"].map(text => [row(original, text), null]))).data
  expect(whole.messages.map(m => m.id)).toEqual(original.messages.filter((_, i) => i !== 1).map(m => m.id))
  expect(replaceHistory(original, { [row(original, "First")]: null }).data.messages).toEqual(original.messages.slice(1))
})

test("excluding an error keeps the call valid while other output remains", () => {
  const original = chat()
  const message = original.messages[1]!
  if (message.type !== "assistant") throw Error()
  Object.assign(message.content[2]!, { state: { status: "error", input: {}, error: { type: "test", message: "Failure" }, content: [{ type: "text", text: "partial" }] } })
  const { data } = replaceHistory(original, { [row(original, "Failure")]: null })
  expect(data.messages[1]).toMatchObject({ content: [{}, {}, { id: "call_a", state: { error: { message: expect.stringContaining("Removed.") }, content: [{ text: "partial" }] } }, {}] })
})

test("everything cannot be removed, and a message cannot be saved empty", () => {
  const original = chat()
  const all = Object.fromEntries(texts(original).map((_, i) => [i, null]))
  expect(() => replaceHistory(original, all)).toThrow("at least one turn")
  expect(replaceHistory(original, all, [{ at: 0, role: "user", content: "Fresh start" }]).data.messages.filter(m => m.type === "user")).toHaveLength(1)
  expect(() => replaceHistory(original, { 0: "  " })).toThrow("Exclude the message")
})

test("insertions at the start, middle and end sort between their neighbours", async () => {
  const original = chat()
  const count = texts(original).length
  const { data } = replaceHistory(original, {}, [
    { at: 0, role: "user", content: "a" }, { at: 0, role: "assistant", content: "b" }, { at: 0, role: "system", content: "c" },
    { at: 1, role: "user", content: "d" }, { at: 1, role: "user", content: "e" },
    { at: count, role: "user", content: "f" }, { at: count, role: "assistant", content: "g" },
  ])
  expect(texts(data).filter(text => text.length === 1).join("")).toBe("abcdefg")
  expect(texts(data).slice(0, 4)).toEqual(["a", "b", "c", "First"])
  expect(sorted(data)).toBe(true)
  // Whatever the server mints next, at least a millisecond later, must still sort last.
  await Bun.sleep(2)
  expect(data.messages.at(-1)!.id < ascendingID("msg")).toBe(true)
  const again = replaceHistory(data, {}, [{ at: 1, role: "user", content: "h" }, { at: 4, role: "user", content: "i" }]).data
  expect(sorted(again)).toBe(true)
})

test("insertions sort between IDs that leave no room or have another format", () => {
  for (const ids of [
    ["msg_000000000001AAAAAAAAAAAAAA", "msg_000000000001AAAAAAAAAAAAAB"], ["msg_a", "msg_a0"], ["msg_a", "msg_a-"], ["msg_a", "msg_a-0"], ["msg_a", "msg_a00"],
    ["msg_000000000000AAAAAAAAAAAAAA", "msg_b"], ["msg_0", "msg_1b2c-44"], ["msg_", "msg_0"],
  ]) {
    const data = replaceHistory(session([user(ids[0]!, "A"), user(ids[1]!, "B")]), {}, [0, 1, 1, 1, 1, 2].map((at, i) => ({ at, role: "user", content: `n${i}` }))).data
    expect(texts(data)).toEqual(["n0", "A", "n1", "n2", "n3", "n4", "B", "n5"])
    expect(new Set(data.messages.map(m => m.id)).size).toBe(8)
    // Nothing made of ID characters sorts before a bare prefix or between "x" and "x-".
    if (ids[0] !== "msg_" && ids[1] !== "msg_a-") expect(sorted(data)).toBe(true)
  }
  const unsorted = replaceHistory(session([user("msg_z", "A"), user("msg_a", "B")]), {}, [{ at: 1, role: "user", content: "n" }]).data
  expect(texts(unsorted)).toEqual(["A", "n", "B"])
})

test("only summaries made after the edit are disabled", () => {
  const summary = (id: string): SessionMessageInfo => ({ id, type: "compaction", status: "completed", reason: "auto", summary: id, time: { created: 1 } })
  const original = session([user("msg_a", "A"), summary("msg_b"), user("msg_c", "C"), summary("msg_d")])
  const status = (data: SessionTransferData) => data.messages.flatMap(m => m.type === "compaction" ? [m.status] : [])
  const edited = replaceHistory(original, { 1: "Changed" })
  expect(status(edited.data)).toEqual(["completed", "failed"])
  expect(edited.notes.join()).toContain("summary")
  expect(status(replaceHistory(original, { 1: null }).data)).toEqual(["completed", "failed"])
  expect(status(replaceHistory(original, {}, [{ at: 2, role: "user", content: "End" }]).data)).toEqual(["completed", "completed"])
  expect(status(replaceHistory(original, {}, [], "New title").data)).toEqual(["completed", "completed"])
})

test("a staged undo keeps its boundary and its undone turns", () => {
  const original = chat()
  original.info.revert = { messageID: original.messages[4]!.id }
  expect(texts(original)).not.toContain("Second")
  const { data } = replaceHistory(original, { 0: null }, [{ at: texts(original).length, role: "user", content: "Before the undone turn" }])
  expect(data.info.revert).toEqual(original.info.revert)
  expect(data.messages.at(-1)).toEqual(original.messages[4]!)
  expect(data.messages.at(-2)).toMatchObject({ text: "Before the undone turn" })
  expect(sorted(data)).toBe(true)
})

test("README example: correct the first answer and drop the argument", async () => {
  const { messages } = parseTranscript(await Bun.file("examples/stuck-on-mysql.json").json())
  const original = session(messages.map(({ role, content }, i) => {
    const id = `msg_example${String(i).padStart(3, "0")}`
    return role === "user" ? user(id, content) : reply(id, [{ type: "text", text: content }])
  }))
  const drop = Object.fromEntries([4, 5, 6, 7, 8, 9].map(i => [i, null]))
  const { data } = replaceHistory(original, { 1: "Done. This project uses Postgres.", ...drop })
  expect(data.messages.map(m => m.id)).toEqual(original.messages.slice(0, 4).map(m => m.id))
  expect(JSON.stringify(data.messages)).not.toMatch(/mysql/i)
})
