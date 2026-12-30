import { ImportError, fail, isRecord } from "../errors"
import { checkStructure } from "../limits"
import type { Document, Transcript } from "../types"
import { parseTranscript } from "./transcript"

type Row = Record<string, unknown>
type Messages = Transcript["messages"]

export class ConversationChoice extends ImportError {
  constructor(readonly titles: string[]) {
    super([{ code: "conversation_choice", path: "$", message: `This export contains ${titles.length} conversations. Choose one in Relay or provide a single conversation object.` }])
  }
}

// Only visible dialogue crosses the format boundary. In particular we never
// convert tool results, reasoning or developer instructions into user turns.
function add(messages: Messages, role: unknown, content: unknown) {
  if (role !== "user" && role !== "assistant") return
  const text = typeof content === "string" ? content : Array.isArray(content)
    ? content.flatMap(part => {
      if (typeof part === "string") return [part]
      if (isRecord(part) && ["text", "input_text", "output_text", "audio_transcription"].includes(String(part.type ?? part.content_type)) && typeof part.text === "string") return [part.text]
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

// Codex records what its harness injects, such as AGENTS.md, as user messages.
const injected = /^\s*(?:# AGENTS\.md instructions\b[^]*<\/INSTRUCTIONS>|<(environment_context|user_instructions|skill|user_shell_command|turn_aborted|subagent_notification|hook_prompt)\b[^]*<\/\1>)\s*$/i

function codex(list: Row[]) {
  const messages: Messages = []
  for (const row of list) {
    const m = row.payload
    if (!isRecord(m)) continue
    if (row.type === "response_item" && m.type === "message") {
      add(messages, m.role, m.role === "user" && Array.isArray(m.content)
        ? m.content.filter(part => !isRecord(part) || typeof part.text !== "string" || !injected.test(part.text)) : m.content)
    } else if (row.type === "event_msg" && m.type === "thread_rolled_back" && Number(m.num_turns) > 0) {
      // A rewind only appends this marker; the dropped turns stay in the file.
      const turns = messages.flatMap((message, i) => message.role === "user" ? [i] : [])
      messages.length = turns.at(-Number(m.num_turns)) ?? turns[0] ?? messages.length
    }
  }
  return messages
}

// Follow parentUuid from the newest turn, so rewound turns stay out. Compaction
// cuts that chain, and old files can miss rows: go on from logicalParentUuid or
// the row before the gap rather than lose history.
function claudeCode(list: Row[]) {
  const main = list.filter(row => !row.isSidechain)
  const at = new Map<unknown, number>()
  main.forEach((row, i) => { if (typeof row.uuid === "string" && !at.has(row.uuid)) at.set(row.uuid, i) })
  const turn = (row: Row): row is Row & { message: Row } => (row.type === "user" || row.type === "assistant") && isRecord(row.message)
  const before = (i: number) => main.findLastIndex((row, j) => j < i && at.get(row.uuid) === j)
  const kept = new Set<Row>(), blocks = new Set<unknown>()
  let i = main.findLastIndex(row => turn(row) && at.has(row.uuid))
  if (i < 0) return main
  while (i >= 0) {
    const row = main[i]!
    if (kept.has(row)) fail("branch", "Invalid or cyclic conversation branch")
    kept.add(row)
    if (row.type === "assistant" && turn(row) && row.message.id) blocks.add(row.message.id)
    if (row.parentUuid == null && row.subtype !== "compact_boundary") break
    i = at.get(row.parentUuid) ?? at.get(row.logicalParentUuid) ?? before(i)
  }
  // One reply is stored as a row per block; parallel calls leave some off the chain.
  return main.filter(row => kept.has(row) || (row.type === "assistant" && turn(row) && blocks.has(row.message.id)))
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
    const title = (row: Row) => row.type === "session_info" ? row.name : row.type === "title" || row.type === "title_change" ? row.title : undefined
    const named = list.findLast(row => { const name = title(row); return typeof name === "string" && name.trim() })
    return converted("omp", messages, named ? title(named) : header.title)
  }
  if (list.some(row => row.type === "session_meta" || row.type === "response_item")) {
    return converted("codex", codex(list))
  }
  if (list.some(row => (row.type === "user" || row.type === "assistant") && isRecord(row.message))) {
    for (const row of claudeCode(list)) {
      if (row.isMeta || !isRecord(row.message) || row.type !== row.message.role) continue
      if (row.isCompactSummary && messages.length) continue
      const { content } = row.message
      if (typeof content === "string" && /^\s*<(?:local-command-(?:stdout|stderr|caveat)|bash-(?:stdout|stderr))>/.test(content)) continue
      add(messages, row.type, content)
    }
    return converted("claude-code", messages, list.findLast(row => row.type === "custom-title")?.customTitle)
  }
}
