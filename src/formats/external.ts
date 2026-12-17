import { fail, isRecord } from "../errors"
import { checkStructure } from "../limits"
import type { Document, Transcript } from "../types"
import { parseTranscript } from "./transcript"

type Row = Record<string, unknown>
type Messages = Transcript["messages"]

export class ConversationChoice extends Error {
  constructor(readonly titles: string[]) {
    super(`This export contains ${titles.length} conversations. Choose one in Relay or provide a single conversation object.`)
  }
}

// Only visible dialogue crosses the format boundary. In particular we never
// convert tool results, reasoning or developer instructions into user turns.
function add(messages: Messages, role: unknown, content: unknown) {
  if (role !== "user" && role !== "assistant") return
  const text = typeof content === "string" ? content : Array.isArray(content)
    ? content.flatMap(part => {
      if (typeof part === "string") return [part]
      if (isRecord(part) && ["text", "input_text", "output_text"].includes(String(part.type)) && typeof part.text === "string") return [part.text]
      return []
    }).join("\n") : ""
  if (text.trim()) messages.push({ role, content: text })
}

function converted(format: "chatgpt" | "claude-code" | "codex" | "omp", messages: Messages, title?: unknown): Document {
  if (!messages.length) fail("no_dialogue", "No visible user or assistant text was found in this conversation")
  const name = typeof title === "string" && title.trim() ? title.trim() : undefined
  return { format, data: parseTranscript({ format: "opencode-transcript", version: 1, ...(name && { title: name }), messages }) }
}

// Branches are alternatives. Follow one leaf back to the root instead of
// splicing unrelated replies together in storage order.
function branch(nodes: Map<string, Row>, leaf: unknown, key: string) {
  const seen = new Set<string>(), rows: Row[] = []
  while (leaf != null) {
    if (typeof leaf !== "string" || seen.has(leaf)) fail("branch", "Invalid or cyclic conversation branch")
    const row = nodes.get(leaf)
    if (!row) fail("branch", "Missing parent in conversation branch; please use a complete export")
    seen.add(leaf)
    rows.push(row)
    leaf = row[key]
  }
  return rows.reverse()
}

export function external(value: unknown, choice?: number): Document | undefined {
  const list = Array.isArray(value) ? value : [value]
  if (!list.length || !list.every(isRecord)) return
  checkStructure(list)
  const messages: Messages = []
  if (list.every(row => isRecord(row.mapping) && "current_node" in row)) {
    if (list.length > 1 && choice === undefined) {
      throw new ConversationChoice(list.map((row, i) => typeof row.title === "string" && row.title.trim() ? row.title : `Conversation ${i + 1}`))
    }
    const chat = list[choice ?? 0]
    if (!chat || !isRecord(chat.mapping)) fail("choice", "Unknown conversation")
    const nodes = new Map<string, Row>()
    for (const [id, node] of Object.entries(chat.mapping)) if (isRecord(node)) nodes.set(id, node)
    for (const row of branch(nodes, chat.current_node, "parent")) {
      const m = row.message
      if (!isRecord(m) || !isRecord(m.author) || !isRecord(m.content)) continue
      if (isRecord(m.metadata) && m.metadata.is_visually_hidden_from_conversation) continue
      if (m.recipient && m.recipient !== "all") continue
      if (["text", "multimodal_text"].includes(String(m.content.content_type))) add(messages, m.author.role, m.content.parts)
    }
    return converted("chatgpt", messages, chat.title)
  }
  const header = list.find(row => row.type === "session")
  if (header && list.some(row => row.type === "message")) {
    const entries = list.filter(row => row.type !== "session" && row.type !== "title")
    const linked = entries.filter(row => typeof row.id === "string" && "parentId" in row)
    const rows = linked.length ? branch(new Map(linked.map(row => [String(row.id), row])), linked.at(-1)?.id, "parentId") : entries
    for (const row of rows) {
      if (row.type === "message" && isRecord(row.message)) add(messages, row.message.role, row.message.content)
    }
    return converted("omp", messages, list.findLast(row => row.type === "title" || row.type === "session_info")?.title ?? header.title)
  }
  if (list.some(row => row.type === "session_meta" || row.type === "response_item")) {
    for (const row of list) {
      const m = row.payload
      if (row.type === "response_item" && isRecord(m) && m.type === "message") add(messages, m.role, m.content)
    }
    return converted("codex", messages)
  }
  if (list.some(row => (row.type === "user" || row.type === "assistant") && isRecord(row.message))) {
    for (const row of list) {
      if (row.isSidechain || row.isMeta || !isRecord(row.message) || row.type !== row.message.role) continue
      add(messages, row.type, row.message.content)
    }
    return converted("claude-code", messages, list.findLast(row => row.type === "custom-title")?.customTitle)
  }
}
