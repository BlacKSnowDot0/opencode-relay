import { expect, test } from "bun:test"
import { ascendingID, prepareImport, META } from "../src/transfer"
import { destination, nativeFixture, transcript } from "./fixtures"

test("authored turns get valid, fresh metadata without changing content", () => {
  const a = prepareImport({ format: "transcript", data: transcript }, destination, { now: 5000 })
  const b = prepareImport({ format: "transcript", data: transcript }, destination, { now: 5000 })
  expect(a.data.info.id).not.toBe(b.data.info.id)
  expect(a.data.messages[0]!.id).not.toBe(b.data.messages[0]!.id)
  expect(a.pending.fingerprint).toBe(b.pending.fingerprint)
  expect(a.data.info.location).toEqual(destination.location)
  expect(a.data.messages.map(m => m.type)).toEqual(["user", "assistant"])
  const assistant = a.data.messages[1]!
  expect(assistant.type === "assistant" && assistant.content[0]).toEqual({ type: "text", text: transcript.messages[1]!.content })
  expect(assistant.time.created).toBe(4999)
})

test("native copy rehomes session state and preserves content, IDs inside text, selection history", () => {
  const source = nativeFixture()
  const before = JSON.stringify(source)
  const result = prepareImport({ format: "native", data: source }, destination)
  expect(JSON.stringify(source)).toBe(before)
  expect(result.data.info.parentID).toBeUndefined()
  expect(result.data.info.permissions).toBeUndefined()
  expect(result.data.info.revert).toBeUndefined()
  expect(result.data.info.agent).toBe(destination.agent)
  expect(result.data.info.model).toEqual(destination.model)
  expect(result.data.messages.slice(0, source.messages.length).map(m => m.type)).toEqual(source.messages.map(m => m.type))
  expect(result.data.messages.at(-1)).toMatchObject({ type: "location-switched", location: destination.location })
  expect(result.data.info.cost).toBe(0.25)
  const assistant = result.data.messages[1]!
  // Content, tool IDs, inputs, and results are preserved; part times are rebased.
  expect(assistant.type === "assistant" && assistant.content[1]).toMatchObject({
    type: "tool", id: "call_source", name: "read",
    state: { status: "completed", input: { path: "note.txt" }, content: [{ type: "text", text: "hello" }] },
  })
})

test("unfinished history is settled explicitly and provider state is archived", () => {
  const source = nativeFixture()
  const assistant = source.messages[1]!
  if (assistant.type !== "assistant") throw new Error()
  delete assistant.time.completed
  assistant.native = { previous_response_id: "foreign" }
  assistant.snapshot = { start: "snap_foreign", files: ["a.txt"] }
  assistant.content.push({ type: "tool", id: "call_running", name: "shell", time: { created: 1002 }, state: { status: "streaming", input: '{"command":' } })
  source.messages.push({ id: "msg_partial_compact", type: "compaction", status: "running", reason: "auto", time: { created: 1003 }, summary: "partial" })
  const result = prepareImport({ format: "native", data: source }, destination)
  const normalized = result.data.messages[1]!
  if (normalized.type !== "assistant") throw new Error()
  expect(normalized.time.completed).toBeDefined()
  expect(normalized.native).toBeUndefined()
  expect(normalized.metadata?.[META]).toHaveProperty("native", { previous_response_id: "foreign" })
  const tool = normalized.content.at(-1)!
  expect(tool.type === "tool" && tool.state.status).toBe("error")
  const compaction = result.data.messages.find(m => m.type === "compaction" && m.status === "failed")!
  expect(compaction.type === "compaction" && compaction.status).toBe("failed")
  expect(result.notes.length).toBeGreaterThan(0)
})

test("native checkpoints become non-bounding while genuine text summaries remain active", () => {
  const source = nativeFixture()
  source.messages.push({ id: "msg_checkpoint", type: "compaction", status: "completed", reason: "auto", time: { created: 1100 }, summary: "", native: { messages: [] } })
  const result = prepareImport({ format: "native", data: source }, destination)
  expect(result.data.messages.find(m => m.type === "compaction" && m.status === "completed")).toMatchObject({ summary: "We inspected the file. User asked to inspect note.txt." })
  const converted = result.data.messages.find(m => m.type === "compaction" && m.status === "failed")!
  expect(converted.metadata?.[META]).toHaveProperty("nativeCheckpoint.native.messages")
  expect(result.notes.join()).toContain("non-bounding")
})

test("hosted tools become provider-neutral text with original payload archived", () => {
  const source = nativeFixture()
  const assistant = source.messages[1]!
  if (assistant.type !== "assistant") throw new Error()
  const tool = assistant.content[1]!
  if (tool.type !== "tool") throw new Error()
  tool.name = "web_search_preview"
  tool.executed = true
  tool.native = { type: "server_tool_use", result: [{ type: "web_search_result", title: "Result" }] }
  const result = prepareImport({ format: "native", data: source }, destination)
  const normalized = result.data.messages[1]!
  expect(normalized.type === "assistant" && normalized.content.some(p => p.type === "tool")).toBe(false)
  expect(normalized.type === "assistant" && normalized.finish).toBe("stop")
  expect(JSON.stringify(normalized)).toContain("Imported hosted tool")
  expect((normalized.metadata?.[META] as { contentState: Record<string, unknown> }).contentState["1.hosted"]).toBeDefined()
})

test("successive copies preserve original archives, authored markers and untouched timestamps", () => {
  const source = nativeFixture()
  const assistant = source.messages[1]!
  if (assistant.type !== "assistant") throw new Error()
  delete assistant.time.completed
  assistant.native = { original: true }
  assistant.snapshot = { start: "original-snapshot" }
  assistant.metadata = { [META]: { authored: true, usage: "unknown" } }
  let data = source
  for (let copy = 0; copy < 3; copy++) data = prepareImport({ format: "native", data }, destination, { now: 5000 }).data
  const provenance = data.messages[1]!.metadata![META]
  expect(provenance).toHaveProperty("authored", true)
  expect(provenance).toHaveProperty("native", { original: true })
  expect(provenance).toHaveProperty("snapshot", { start: "original-snapshot" })
  expect(provenance).toHaveProperty("model", { providerID: "missing-provider", id: "old-model" })
  // First copy rebased 1001 by the shift to end at 5000 (latest source time 1006).
  expect(provenance).toHaveProperty("time", { created: 4995 })
  expect(provenance).toHaveProperty("id", "msg_answer")
  expect((provenance as { copyIDs: string[] }).copyIDs).toHaveLength(3)
})

test("imported IDs are native ascending IDs, strictly increasing in message order", () => {
  // The TUI keeps rows with `message.id < revertBoundary` and the client cache
  // drops rows with `id >= committedBoundary`; IDs must sort chronologically.
  const result = prepareImport({ format: "native", data: nativeFixture() }, destination)
  expect(result.data.info.id).toMatch(/^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
  const ids = result.data.messages.map(m => m.id)
  for (const messageID of ids) expect(messageID).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
  expect(ids).toEqual([...ids].sort())
  expect(new Set(ids).size).toBe(ids.length)

  // A boundary minted later (the next live user message) keeps all imported rows.
  const boundary = ascendingID("msg")
  expect(ids.every(messageID => messageID < boundary)).toBe(true)
  // The TUI's `id < boundary` row filter at the last user turn keeps exactly
  // the turns before it — not the whole transcript.
  const pairs = prepareImport({ format: "transcript", data: { format: "opencode-transcript", version: 1, messages: [
    { role: "user", content: "Q1" }, { role: "assistant", content: "A1" },
    { role: "user", content: "Q2" }, { role: "assistant", content: "A2" },
    { role: "user", content: "Q3" }, { role: "assistant", content: "A3" },
  ] } }, destination)
  const lastUserID = pairs.data.messages[4]!.id
  expect(pairs.data.messages.filter(m => m.id < lastUserID).map(m => m.type)).toEqual(["user", "assistant", "user", "assistant"])

  // Successive imports never reuse or invert the ordering.
  const later = prepareImport({ format: "native", data: nativeFixture() }, destination)
  expect(later.data.messages.every(m => ids.every(previous => previous < m.id))).toBe(true)
})

test("native import relabels models with the destination model and rebases times to import", () => {
  const source = nativeFixture()
  const before = JSON.stringify(source)
  const result = prepareImport({ format: "native", data: source }, destination, { now: 5000 })
  expect(JSON.stringify(source)).toBe(before)

  const assistant = result.data.messages[1]!
  expect(assistant.type === "assistant" && assistant.model).toEqual(destination.model)
  expect(assistant.metadata?.[META]).toHaveProperty("model", { providerID: "missing-provider", id: "old-model" })
  const switched = result.data.messages.find(m => m.type === "model-switched")!
  expect(switched.type === "model-switched" && switched.model).toEqual(destination.model)
  expect(switched.metadata?.[META]).toHaveProperty("model", { providerID: "missing-provider", id: "old-model" })

  // Latest source time is 1006 (model-switched); everything shifts by 3994.
  expect(result.data.info.metadata?.[META]).toHaveProperty("timeShift", 3994)
  expect(result.data.messages[0]!.time.created).toBe(4994)
  expect(assistant.time).toEqual({ created: 4995, completed: 4996 })
  const compaction = result.data.messages.find(m => m.type === "compaction")!
  expect(compaction.time.created).toBe(4997)
  expect(result.notes.join()).toContain("relabeled")
  expect(result.notes.join()).toContain("rebased")
})

test("assistant first-token timestamps (recorded by OpenCode 2.4.1) are rebased with their message", () => {
  const source = nativeFixture()
  const assistant = source.messages[1]!
  if (assistant.type !== "assistant") throw new Error()
  assistant.time = { created: 1001, firstToken: 1010, completed: 1011 }
  const result = prepareImport({ format: "native", data: source }, destination, { now: 5000 })
  // The first-token stamp is the newest source time, so it determines the shift.
  const normalized = result.data.messages[1]!
  expect(normalized.type === "assistant" && normalized.time).toEqual({ created: 4990, firstToken: 4999, completed: 5000 })
  expect(result.data.info.metadata?.[META]).toHaveProperty("timeShift", 3989)
  // A uniform shift keeps the order of the stamps inside the message.
  if (normalized.type !== "assistant") throw new Error()
  expect(normalized.time.created).toBeLessThan(normalized.time.firstToken!)
  expect(normalized.time.firstToken!).toBeLessThanOrEqual(normalized.time.completed!)
})

test("portable timestamps are rebased to import time with gaps preserved", () => {
  const now = 1_700_000_000_000
  const doc = { format: "opencode-transcript" as const, version: 1 as const, messages: [
    { role: "user" as const, content: "Q", timestamp: "2020-01-01T00:00:00Z" },
    { role: "assistant" as const, content: "A", timestamp: "2020-01-01T00:01:00Z" },
  ] }
  const result = prepareImport({ format: "transcript", data: doc }, destination, { now })
  expect(result.data.messages[0]!.time.created).toBe(now - 60_000)
  expect(result.data.messages[1]!.time.created).toBe(now)
  expect(result.data.info.metadata?.[META]).toHaveProperty("timeShift", now - Date.parse("2020-01-01T00:01:00Z"))
})

test("staged revert excludes the boundary and tail from active history", () => {
  const source = nativeFixture()
  source.info.revert = { messageID: "msg_compact" }
  const result = prepareImport({ format: "native", data: source }, destination)
  expect(result.data.messages.map(m => m.type)).toEqual(["user", "assistant"])
  expect(result.data.info.metadata?.[META]).toHaveProperty("revertedMessages", source.messages.slice(2))
  expect(result.data.info.revert).toBeUndefined()
  expect(result.notes.join()).toContain("staged-undone")
})

test("legacy 2.0.x native fields (providerState, providerContext, recent, reasoning.state) normalize cleanly", () => {
  const source = nativeFixture() as any
  source.messages[1].providerState = { previous_response_id: "legacy_resp" }
  source.messages[1].content.unshift({ type: "reasoning", text: "Legacy thought", state: { signature: "sig_20" } })
  source.messages[1].content[2].providerState = { call_meta: 1 }
  source.messages[1].content[2].providerResultState = { result_meta: 2 }
  source.messages[2].summary = "Compacted summary."
  source.messages[2].recent = "Recent context."
  source.messages[2].providerState = { compact_state: true }
  source.messages.push({
    id: "msg_legacy_checkpoint", type: "compaction", status: "completed", reason: "auto",
    time: { created: 1100 }, summary: "", recent: "",
    providerContext: { version: 1, messages: [] },
  })
  const result = prepareImport({ format: "native", data: source }, destination)
  const assistant = result.data.messages[1] as any
  expect(assistant.providerState).toBeUndefined()
  expect(assistant.content[0].state).toBeUndefined()
  expect(assistant.content[2].providerState).toBeUndefined()
  expect(assistant.content[2].providerResultState).toBeUndefined()
  expect(assistant.metadata?.[META]).toHaveProperty("providerState", { previous_response_id: "legacy_resp" })
  const compact = result.data.messages[2] as any
  expect(compact.recent).toBeUndefined()
  expect(compact.providerState).toBeUndefined()
  expect(compact.summary).toBe("Compacted summary.\n\nRecent context.")
  const checkpoint = result.data.messages.find(m => m.type === "compaction" && m.status === "failed")
  expect(checkpoint).toMatchObject({ type: "compaction", status: "failed", error: { type: "import.checkpoint" } })
})
