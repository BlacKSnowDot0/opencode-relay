import { createHash, randomBytes, randomUUID } from "node:crypto"
import type { JsonValue, SessionMessageInfo, SessionTransferData, TokenUsageInfo } from "@opencode/client"
import type { Destination, Document, PreparedImport } from "./types"
import { parseNative } from "./formats/native"
import { checkStructure } from "./limits"
import { fail, isRecord } from "./errors"

export const META = "opencode-import"

export const ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
let lastIDTimestamp = 0
let idCounter = 0

// Mint IDs in OpenCode's native "ascending" format: 12 hex chars encoding
// (epoch-ms * 0x1000 + counter), then 14 random chars. Native clients compare
// message IDs as strings — the TUI keeps rows with `id < revertBoundary` and
// the client cache drops rows with `id >= committedBoundary` — so imported
// IDs must sort chronologically like server-minted ones. Random IDs sorted
// after later native IDs and made /undo hide the whole imported history.
export function ascendingID(prefix: string): string {
  const timestamp = Date.now()
  if (timestamp !== lastIDTimestamp) { lastIDTimestamp = timestamp; idCounter = 0 }
  idCounter++
  const value = BigInt(timestamp) * 0x1000n + BigInt(idCounter)
  let time = ""
  for (let index = 0; index < 6; index++) time += Number((value >> BigInt(40 - 8 * index)) & 0xffn).toString(16).padStart(2, "0")
  return `${prefix}_${time}${Array.from(randomBytes(14), byte => ID_CHARS[byte % 62]).join("")}`
}

const id = ascendingID
export const zeroUsage = (): TokenUsageInfo => ({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })

export function canonical(value: unknown): string {
  checkStructure(value)
  function encode(item: unknown): string {
    if (Array.isArray(item)) return `[${item.map(encode).join(",")}]`
    if (item && typeof item === "object") return `{${Object.entries(item).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${encode(v)}`).join(",")}}`
    return JSON.stringify(item)
  }
  return encode(value)
}

export function fingerprint(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex")
}

// `firstToken` sits on assistant messages; sessions exported before 2.4 lack it.
const TIME_KEYS = new Set(["created", "completed", "streamed", "ran", "firstToken"])

// Visit every `time` record's timestamp fields (message, reasoning, tool,
// shell, compaction times) without touching metadata payloads.
function walkTimes(value: unknown, fn: (record: Record<string, unknown>, key: string) => void): void {
  if (Array.isArray(value)) { for (const child of value) walkTimes(child, fn); return }
  if (!isRecord(value)) return
  for (const [key, child] of Object.entries(value)) {
    if (key === "metadata") continue
    if (key === "time" && isRecord(child)) {
      for (const field of Object.keys(child)) if (TIME_KEYS.has(field) && typeof child[field] === "number") fn(child, field)
    }
    walkTimes(child, fn)
  }
}

// Shift a message list so its newest timestamp lands on `now`, preserving the
// gaps between messages. Returns the applied shift (0 when already current).
function rebaseTimes(messages: SessionMessageInfo[], now: number): number {
  let latest = -Infinity
  for (const message of messages) walkTimes(message, (record, key) => { latest = Math.max(latest, record[key] as number) })
  if (!Number.isFinite(latest)) return 0
  const shift = now - latest
  if (shift === 0) return 0
  for (const message of messages) walkTimes(message, (record, key) => { record[key] = (record[key] as number) + shift })
  return shift
}

type ToolPart = Extract<Extract<SessionMessageInfo, { type: "assistant" }>["content"][number], { type: "tool" }>

// Hosted calls only replay with their provider state, so history without it keeps them as text.
export function hostedText(part: ToolPart, label = "Imported hosted tool") {
  const { state } = part
  const result = state.status === "running" || state.status === "streaming"
    ? "Interrupted before a result was recorded."
    : [state.status === "error" ? state.error.message : "", ...(state.content ?? []).map(content => content.type === "text" ? content.text : `[File: ${content.name ?? content.mime}] ${content.uri}`)].filter(Boolean).join("\n")
  return { type: "text" as const, text: `[${label}: ${part.name} (${part.id})]\nInput: ${typeof state.input === "string" ? state.input : canonical(state.input)}\nResult:\n${result}` }
}

function normalizeMessage(source: SessionMessageInfo, now: number, notes: Set<string>, model: Destination["model"]): SessionMessageInfo {
  let message = structuredClone(source)
  message.id = id("msg")
  const previous = source.metadata?.[META]
  const original: Record<string, JsonValue> = isRecord(previous) ? structuredClone(previous) as Record<string, JsonValue> : {}
  original.id ??= source.id
  const copies = Array.isArray(original.copyIDs) ? original.copyIDs.filter((item): item is string => typeof item === "string") : []
  original.copyIDs = [...copies, source.id]
  const archive = (key: string, value: unknown) => {
    if (value === undefined) return
    if (!(key in original)) original[key] = structuredClone(value) as JsonValue
    else if (canonical(original[key]) !== canonical(value)) {
      const revisions = Array.isArray(original.revisions) ? original.revisions : []
      original.revisions = [...revisions, { key, value: structuredClone(value) as JsonValue, copiedFrom: source.id }]
    }
  }

  if (message.type === "assistant") {
    const legacyAssistant = message as Record<string, unknown>
    archive("model", message.model)
    if (canonical(message.model) !== canonical(model)) {
      message.model = structuredClone(model)
      notes.add("Assistant turns were relabeled with the destination model; original models are archived in provenance.")
    }
    archive("snapshot", message.snapshot)
    archive("native", message.native)
    archive("providerState", legacyAssistant.providerState)
    archive("retry", message.retry)
    archive("credentialID", message.credentialID)
    if (message.snapshot) notes.add("Filesystem snapshot references were archived as provenance; file undo is unavailable for imported turns.")
    if (message.native || legacyAssistant.providerState !== undefined) notes.add("Provider continuation state was archived; the next turn uses the destination model.")
    delete message.snapshot
    delete message.native
    delete legacyAssistant.providerState
    delete message.retry
    delete message.credentialID
    const contentState: Record<string, JsonValue> = {}
    message.content = message.content.map((part, index) => {
      if (part.type === "tool") {
        const legacyTool = part as Record<string, unknown>
        if (part.executed === true) {
          contentState[`${index}.hosted`] = structuredClone(part)
          notes.add("Provider-hosted tool calls were converted to historical text so they can continue on the destination model.")
          return hostedText(part)
        }
        if (part.native) {
          contentState[String(index)] = structuredClone(part.native)
          delete part.native
          notes.add("Provider continuation state was archived; the next turn uses the destination model.")
        }
        if (legacyTool.providerState !== undefined || legacyTool.providerResultState !== undefined) {
          contentState[String(index)] = JSON.parse(JSON.stringify({ providerState: legacyTool.providerState, providerResultState: legacyTool.providerResultState }))
          delete legacyTool.providerState
          delete legacyTool.providerResultState
          notes.add("Provider continuation state was archived; the next turn uses the destination model.")
        }
        if (part.state.status === "running" || part.state.status === "streaming") {
          contentState[`${index}.unfinished`] = structuredClone(part.state)
          const input = part.state.status === "running" ? part.state.input : {}
          part.state = { status: "error", input, error: { type: "import.interrupted", message: "This tool call was unfinished in the imported transcript." } }
          part.time.completed = Math.max(now, part.time.created)
          notes.add("Unfinished tools were recorded as interrupted historical calls.")
        }
        // A tool output URI may depend on the source machine; keep the link visible
        // as text instead of handing an unresolved file to a new provider request.
        if (part.state.status === "completed" || part.state.status === "error") {
          part.state.content = part.state.content?.map((content, i) => {
            if (content.type !== "file" || content.uri.startsWith("data:")) return content
            contentState[`${index}.file.${i}`] = structuredClone(content)
            notes.add("External tool-file links were retained as text; their contents are not embedded in the export.")
            return { type: "text", text: `[Imported file: ${content.name ?? content.mime}] ${content.uri}` }
          }) as typeof part.state.content
        }
      } else {
        const legacyPart = part as Record<string, unknown>
        if (part.native) {
          contentState[String(index)] = structuredClone(part.native)
          delete part.native
          notes.add("Provider continuation state was archived; the next turn uses the destination model.")
        }
        if (legacyPart.state !== undefined || legacyPart.providerState !== undefined) {
          contentState[String(index)] = structuredClone(legacyPart.state ?? legacyPart.providerState) as JsonValue
          delete legacyPart.state
          delete legacyPart.providerState
          notes.add("Provider continuation state was archived; the next turn uses the destination model.")
        }
      }
      return part
    })
    if (message.finish === "tool-calls" && !message.content.some(part => part.type === "tool")) message.finish = "stop"
    if (Object.keys(contentState).length) archive("contentState", contentState)
    if (message.time.completed === undefined) {
      archive("time", message.time)
      message.time.completed = Math.max(now, message.time.created)
      message.finish ??= "stop"
      notes.add("Unfinished assistant text was preserved as a completed historical turn.")
    }
  } else if (message.type === "model-switched") {
    archive("model", message.model)
    if (canonical(message.model) !== canonical(model)) {
      message.model = structuredClone(model)
      notes.add("Model selection records were relabeled with the destination model; original models are archived in provenance.")
    }
  } else if (message.type === "compaction") {
    if (message.status === "running") {
      archive("unfinishedCompaction", source)
      message = { id: message.id, type: "compaction", status: "failed", time: message.time, reason: message.reason, error: { type: "import.interrupted", message: "Compaction was unfinished at export." } }
      notes.add("Unfinished compactions were recorded as interrupted; prior history remains available.")
    } else if (message.status === "completed") {
      // A completed compaction carrying `native.messages` (2.1+) or `providerContext` (2.0.x)
      // is a provider window that bounds history reads; an empty summary bounds them with nothing.
      const legacyCompaction = message as Record<string, unknown>
      const recent = typeof legacyCompaction.recent === "string" ? legacyCompaction.recent : undefined
      if (recent !== undefined) {
        archive("recent", recent)
        delete legacyCompaction.recent
        if (recent.trim()) message.summary = message.summary.trim() ? `${message.summary}\n\n${recent}` : recent
      }
      const nativeWindow = (isRecord(message.native) && message.native.messages !== undefined) || legacyCompaction.providerContext !== undefined
      if (nativeWindow || !message.summary.trim()) {
        archive("nativeCheckpoint", source)
        message = { id: message.id, type: "compaction", status: "failed", reason: message.reason, time: message.time,
          ...(message.cost !== undefined ? { cost: message.cost } : {}), ...(message.tokens ? { tokens: message.tokens } : {}),
          error: { type: "import.checkpoint", message: "Provider checkpoint archived; preceding conversation remains active." } }
        notes.add("Provider-native or empty checkpoints were made non-bounding; continuation uses the preceding transcript and any earlier text summary.")
      } else {
        archive("native", message.native)
        archive("credentialID", message.credentialID)
        archive("providerState", legacyCompaction.providerState)
        if (message.native || legacyCompaction.providerState !== undefined) notes.add("Compaction provider state was archived; its text summary remains active.")
        delete message.native
        delete message.credentialID
        delete legacyCompaction.providerState
        delete legacyCompaction.providerContext
      }
    }
  } else if (message.type === "shell") {
    archive("shellID", message.shellID)
    // Shell IDs describe source resources, not commands to replay.
    if (message.status === "running") {
      archive("status", message.status)
      message.status = "killed"
      message.time.completed = Math.max(now, message.time.created)
      notes.add("Running shell records were marked interrupted without executing them.")
    }
  }
  message.metadata = { ...source.metadata, [META]: { ...original } }
  return message
}

export function prepareImport(document: Document, destination: Destination, options: { title?: string; fallbackTitle?: string; now?: number } = {}): PreparedImport {
  checkStructure(document)
  const now = options.now ?? Date.now()
  const sessionID = id("ses")
  const operationID = randomUUID()
  const hash = fingerprint(document)
  const notes = new Set<string>()
  const sourceInfo = document.format === "native" ? document.data.info : undefined
  const title = options.title ?? sourceInfo?.title ?? (document.format !== "native" ? document.data.title : undefined) ?? options.fallbackTitle ?? "Imported conversation"
  let messages: SessionMessageInfo[]
  let revertedMessages: SessionMessageInfo[] | undefined
  let timeShift = 0
  if (document.format === "native") {
    const source = parseNative(document.data)
    if (source.messages.some(m => m.type === "compaction" && m.status === "failed" && m.error.type === "import.edited")) {
      notes.add("A summary created after an edited turn was disabled so the corrected history stays in context.")
    }
    let active = source.messages
    if (source.info.revert) {
      const boundary = active.findIndex(message => message.id === source.info.revert!.messageID)
      if (boundary < 0) fail("revert_boundary", "Staged revert boundary is missing", "$.info.revert.messageID")
      revertedMessages = structuredClone(active.slice(boundary))
      active = active.slice(0, boundary)
      notes.add(`${revertedMessages.length} staged-undone records were archived outside active history.`)
    }
    // Rebase onto import time (gaps preserved) on clones; the caller's
    // document and the archived staged-revert tail keep original times.
    active = active.map(message => structuredClone(message))
    timeShift = rebaseTimes(active, now)
    if (timeShift !== 0) notes.add("Message timestamps were rebased to end at import time; relative gaps are preserved and the shift is recorded in session metadata.")
    messages = active.map(message => normalizeMessage(message, now, notes, destination.model))
    const previousLocation = messages.findLast(message => message.type === "location-switched")
    if (previousLocation?.type === "location-switched" && previousLocation.location.directory !== destination.location.directory) {
      messages.push({ id: id("msg"), type: "location-switched", time: { created: now }, location: destination.location,
        projectID: destination.projectID, previous: { location: previousLocation.location }, metadata: { [META]: { destinationTransition: true } } })
      notes.add("A final directory transition identifies the destination as the current working directory.")
    }
  } else {
    messages = document.data.messages.map((message, i) => {
      const created = message.timestamp ? Date.parse(message.timestamp) : now - document.data.messages.length + i
      const base = { id: id("msg"), time: { created }, metadata: { [META]: { authored: true, usage: "unknown" } } }
      return message.role === "user"
        ? { ...base, type: "user", text: message.content }
        : { ...base, type: "assistant", agent: destination.agent, model: destination.model,
            content: [{ type: "text", text: message.content }], finish: "stop", time: { created, completed: created },
            metadata: { [META]: { authored: true, usage: "unknown", originalModel: "unknown" } } }
    })
    if (document.data.messages.some(message => message.timestamp !== undefined)) {
      timeShift = rebaseTimes(messages, now)
      if (timeShift !== 0) notes.add("Message timestamps were rebased to end at import time; relative gaps are preserved and the shift is recorded in session metadata.")
    }
  }
  const data: SessionTransferData = {
    info: {
      id: sessionID, projectID: destination.projectID, location: destination.location,
      title, agent: destination.agent, model: destination.model,
      cost: sourceInfo?.cost ?? 0, tokens: sourceInfo?.tokens ?? zeroUsage(),
      time: { created: now, updated: now },
      metadata: {
        [META]: {
          operationID, fingerprint: hash, format: document.format, importedAt: now,
          ...(document.format !== "native" && document.editedFrom ? { editedFrom: document.editedFrom } : {}),
          ...(sourceInfo ? { source: sourceInfo as unknown as JsonValue } : { usage: "unknown" }),
          ...(timeShift !== 0 ? { timeShift } : {}),
          ...(revertedMessages ? { revertedMessages: revertedMessages as unknown as JsonValue } : {}),
        },
      },
    }, messages,
  }
  // Live selection comes from info; location history also needs a model-facing
  // destination transition because OpenCode includes it in the next request.
  parseNative(data)
  return {
    data, notes: [...notes],
    pending: { operationID, sessionID, fingerprint: hash, historyFingerprint: fingerprint(messages), destination: destination.location.directory, title, count: messages.length, created: now },
  }
}
