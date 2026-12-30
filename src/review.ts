import type { SessionMessageInfo, SessionTransferData } from "@opencode/client"
import { randomUUID } from "node:crypto"
import { MAX_MESSAGES } from "./limits"
import type { Document, Transcript } from "./types"
import { fail, isRecord } from "./errors"
import { parseTranscript } from "./formats/transcript"
import { parseNative } from "./formats/native"

export type Addition = { at: number; role: "user" | "assistant" | "system"; content: string }
export type Row = { role: Addition["role"] | "synthetic" | "tool"; content: string; tool?: string; timestamp?: string; continues?: boolean }
export type Change = Record<string, string | null>
type Part = Extract<SessionMessageInfo, { type: "assistant" }>["content"][number]
// What a row stands for: a whole message, or one part (and one output block) of an assistant message.
export type Target = { index: number; part?: Part; item?: object }
const marker = "[Relay: edited historical output; not re-run]\n"
export const marked = (text: string) => text.startsWith(marker) ? text : marker + text

// Derive both the preview and its setters from the original snapshot. The
// client can address only rows it saw, never arbitrary native object paths.
export function nativeRows(data: SessionTransferData) {
  const rows: Row[] = []
  const targets: Target[] = []
  const setters: Array<(text: string) => void> = []
  let firstEdit = Infinity
  for (const [index, message] of data.messages.entries()) {
    if (message.id === data.info.revert?.messageID) break
    function add(row: Row, apply: (text: string) => void, part?: Part, item?: object) {
      if (targets.at(-1)?.index === index) row.continues = true
      targets.push({ index, part, item })
      rows.push(row)
      setters.push(text => {
        if (text === row.content) return
        firstEdit = Math.min(firstEdit, index)
        apply(row.role === "tool" ? marked(text) : text)
        const prior = message.metadata?.["opencode-import"]
        message.metadata = { ...message.metadata, "opencode-import": {
          ...(isRecord(prior) ? prior : {}), edited: true,
          ...(row.role === "tool" ? { editedToolOutput: true } : {}),
        } }
      })
    }
    if (message.type === "user" || message.type === "system" || message.type === "synthetic")
      add({ role: message.type, content: message.text }, text => { message.text = text })
    if (message.type === "shell" && message.status !== "running" && message.output) {
      const output = message.output
      add({ role: "tool", tool: "shell", content: output.output }, text => {
        const size = Buffer.byteLength(text)
        message.output = { output: text, size, cursor: size, truncated: false }
      })
    }
    if (message.type !== "assistant") continue
    for (const part of message.content) {
      if (part.type === "text") add({ role: "assistant", content: part.text }, text => { part.text = text }, part)
      if (part.type !== "tool") continue
      const state = part.state
      if (state.status !== "completed" && state.status !== "error") continue
      if (state.status === "error") {
        add({ role: "tool", tool: `${part.name} error`, content: state.error.message }, text => { state.error.message = text }, part, state.error)
      }
      for (const item of state.content ?? []) {
        if (item.type === "text") add({ role: "tool", tool: part.name, content: item.text }, text => { item.text = text }, part, item)
      }
    }
  }
  return { rows, targets, setters, firstEdit: () => firstEdit }
}

export function checkEdits(rows: Row[], changes: Change, additions: Addition[], native: boolean): Map<number, Addition[]> {
  if (!Array.isArray(additions) || additions.length > MAX_MESSAGES) fail("edit", "Invalid additions")
  const pending = new Map<number, Addition[]>()
  for (const entry of additions) {
    if (!entry || !Number.isInteger(entry.at) || entry.at < 0 || entry.at > rows.length ||
        !["user", "assistant", ...(native ? ["system"] : [])].includes(entry.role) ||
        typeof entry.content !== "string" || !entry.content.trim()) fail("edit", "Choose a valid position and role and enter message text")
    if (rows[entry.at]?.continues) fail("edit", "Insert before or after the entire assistant message")
    const list = pending.get(entry.at) ?? []
    list.push(entry)
    pending.set(entry.at, list)
  }
  for (const [key, value] of Object.entries(changes)) {
    if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= rows.length || (value !== null && typeof value !== "string"))
      fail("edit", "Expected an existing review row and a text edit or exclusion")
  }
  return pending
}

// Map additions to message indexes. The end is the end of the active history,
// after trailing records that have no row, such as idle markers and summaries.
export function insertionIndexes(data: SessionTransferData, targets: Target[], pending: Map<number, Addition[]>): Map<number, Addition[]> {
  const boundary = data.info.revert ? data.messages.findIndex(message => message.id === data.info.revert!.messageID) : -1
  const end = boundary < 0 ? data.messages.length : boundary
  return new Map([...pending].map(([at, list]) =>
    [at === targets.length ? end : at ? targets[at - 1]!.index + 1 : targets[0]!.index, list]))
}

// A later checkpoint can hide an edit or reintroduce obsolete results.
// Leave earlier checkpoints and any staged-undone tail alone.
export function disableSummaries(data: SessionTransferData, first: number): boolean {
  let disabled = false
  for (const [index, message] of data.messages.entries()) {
    if (message.id === data.info.revert?.messageID) break
    if (index > first && message.type === "compaction" && message.status === "completed") {
      disabled = true
      data.messages[index] = {
        id: message.id, type: "compaction", reason: message.reason, time: message.time, status: "failed",
        error: { type: "import.edited", message: "An earlier turn changed; the original summary no longer applies." },
      }
    }
  }
  return disabled
}

export function review(document: Document): { format: Document["format"]; title?: string; messages: Row[]; notice: string } {
  if (document.format !== "native") return {
    format: document.format, title: document.data.title, messages: document.data.messages,
    notice: ["markdown", "transcript"].includes(document.format) ? "" : "Text only · tool calls, attachments and hidden records are omitted.",
  }
  return { format: "native", title: document.data.info.title, messages: nativeRows(document.data).rows,
    notice: "Edits keep later turns. Tool edits are labeled and never re-run." }
}

export function inserted(data: SessionTransferData, index: number, entry: Addition, id = `msg_${randomUUID().replaceAll("-", "")}`): SessionMessageInfo {
  const created = data.messages[index]?.time.created ?? data.messages.at(-1)?.time.created ?? data.info.time.created
  const base = { id, time: { created }, metadata: { "opencode-import": { authored: true } } }
  if (entry.role !== "assistant") return { ...base, type: entry.role, text: entry.content }
  return { ...base, type: "assistant", time: { created, completed: created }, finish: "stop",
    agent: data.info.agent ?? "build", model: data.info.model ?? { providerID: "relay", id: "authored" },
    content: [{ type: "text", text: entry.content }] }
}

export function editedCopy(document: Document, changes: Change, additions: Addition[] = []): Document {
  const native = document.format === "native" ? structuredClone(document.data) : undefined
  const fields = native ? nativeRows(native) : undefined
  const rows = fields?.rows ?? review(document).messages
  const pending = checkEdits(rows, changes, additions, Boolean(native))
  if (native && fields && !Object.values(changes).includes(null)) {
    for (const [key, text] of Object.entries(changes)) fields.setters[Number(key)]!(text!)
    const insertions = insertionIndexes(native, fields.targets, pending)
    disableSummaries(native, Math.min(fields.firstEdit(), ...[...insertions.keys()].map(index => index - 1)))
    if (pending.size) {
      const result: SessionMessageInfo[] = []
      for (let i = 0; i <= native.messages.length; i++) {
        for (const entry of insertions.get(i) ?? []) result.push(inserted(native, i, entry))
        if (i < native.messages.length) result.push(native.messages[i]!)
      }
      native.messages = result
    }
    return { format: "native", data: parseNative(native) }
  }
  const messages: Transcript["messages"] = []
  function append(row: Row, edit?: string | null) {
    if (edit === null) return
    const content = edit ?? row.content
    if (row.role === "tool") {
      messages.push({ role: "assistant", content: `[Historical tool output: ${row.tool}]\n${edit === undefined ? content : marked(content)}` })
    } else if (row.role === "system" || row.role === "synthetic") {
      messages.push({ role: "assistant", content: `[Historical ${row.role} update]\n${content}` })
    } else {
      messages.push({ role: row.role, content, ...(row.timestamp && { timestamp: row.timestamp }) })
    }
  }
  for (let i = 0; i <= rows.length; i++) {
    for (const entry of pending.get(i) ?? []) append(entry)
    if (i < rows.length) append(rows[i]!, changes[i])
  }
  if (!messages.length) fail("edit", "Keep at least one turn")
  const title = document.format === "native" ? document.data.info.title : document.data.title
  const data = parseTranscript({ format: "opencode-transcript", version: 1, messages, ...(title && { title }) })
  return { format: "transcript", data, editedFrom: document.format }
}
