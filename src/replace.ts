import { randomBytes } from "node:crypto"
import type { SessionMessageInfo, SessionTransferData } from "@opencode/client"
import { fail } from "./errors"
import { parseNative } from "./formats/native"
import { checkEdits, disableSummaries, inserted, insertionIndexes, marked, nativeRows, type Addition, type Change, type Target } from "./review"
import { hostedText, ID_CHARS } from "./transfer"

type Assistant = Extract<SessionMessageInfo, { type: "assistant" }>
export interface Replacement { data: SessionTransferData; notes: string[] }

const random = (size: number) => Array.from(randomBytes(size), byte => ID_CHARS[byte % 62]).join("")
const clock = (id: string | undefined) => /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(id ?? "") ? BigInt(`0x${id!.slice(4, 16)}`) : undefined
const stamped = (value: bigint) => `msg_${value.toString(16).padStart(12, "0")}${random(14)}`

// Clients order messages by comparing IDs as strings (see `ascendingID`), so an
// inserted message needs an ID between its neighbours. Native IDs leave room in
// their clock digits; other IDs are extended. "-" sorts before every ID character.
function idBetween(before: string | undefined, after: string | undefined, share: bigint): string {
  const low = clock(before), high = clock(after)
  if (low !== undefined && high !== undefined && high - low > share) return stamped(low + (high - low) / (share + 1n))
  if (low !== undefined && after === undefined) return stamped(low + 1n)
  if (high !== undefined && before === undefined && high > share) return stamped(high - share)
  let base = before ?? "msg_"
  if (after === undefined || base >= after) return base + random(8)
  while (base.length < after.length) {
    const next = base + random(8)
    if (next < after) return next
    if (after[base.length]! > "-") return `${base}-${random(8)}`
    base += after[base.length]
  }
  return (before ?? "msg_") + random(8)
}

// Reasoning and provider state describe the reply as it was generated. Once its
// text or calls change they would replay the old answer, so they go with it.
function detach(message: Assistant, notes: Set<string>) {
  message.content = message.content.flatMap((part): Assistant["content"] => {
    if (part.type === "reasoning") {
      notes.add("Reasoning saved with an edited reply was removed, because it described the original text.")
      return []
    }
    if (part.type === "tool" && part.executed === true) {
      notes.add("Provider-hosted tool calls in an edited reply were kept as text.")
      return [hostedText(part, "Hosted tool")]
    }
    delete part.native
    return [part]
  })
}

function exclude(data: SessionTransferData, targets: Target[], excluded: Set<number>): { dropped: Set<number>; rewritten: Set<number> } {
  const dropped = new Set<number>(), rewritten = new Set<number>()
  for (const row of excluded) {
    const { index, part, item } = targets[row]!
    if (!part) { dropped.add(index); continue }
    const message = data.messages[index] as Assistant
    if (!message.content.includes(part)) continue
    if (part.type !== "tool" || targets.every((target, i) => target.part !== part || excluded.has(i))) {
      message.content = message.content.filter(other => other !== part)
      rewritten.add(index)
    } else if (part.state.status === "error" && item === part.state.error) part.state.error.message = marked("Removed.")
    else if (part.state.status === "completed" || part.state.status === "error") {
      part.state.content = part.state.content?.filter(other => other !== item) as typeof part.state.content
    }
  }
  return { dropped, rewritten }
}

// Compute the edited form of a session that is saved back under its own ID.
// Unlike `prepareImport` this changes nothing the user did not edit: untouched
// messages keep their IDs, times, model and provider state.
export function replaceHistory(original: SessionTransferData, changes: Change = {}, additions: Addition[] = [], title?: string): Replacement {
  const data = structuredClone(original)
  const notes = new Set<string>()
  if (title !== undefined && title !== original.info.title) {
    if (typeof title !== "string" || !title.trim()) fail("edit", "Enter a session title")
    data.info.title = title.trim()
  }
  const { rows, targets, setters, firstEdit } = nativeRows(data)
  const pending = checkEdits(rows, changes, additions, true)
  const excluded = new Set(Object.keys(changes).filter(key => changes[key] === null).map(Number))
  if (rows.length > 0 && excluded.size === rows.length && !additions.length) fail("edit", "Keep at least one turn")

  const rewritten = new Set<number>(), touched = new Set<number>()
  for (const [key, text] of Object.entries(changes)) {
    const row = Number(key), { index, part } = targets[row]!
    if (text === rows[row]!.content) continue
    touched.add(index)
    if (text === null) continue
    if (rows[row]!.role !== "tool" && !text.trim()) fail("edit", "Exclude the message instead of saving it empty")
    setters[row]!(text)
    if (part && (part.type === "text" || part.type === "tool" && part.executed === true)) rewritten.add(index)
  }
  const first = Math.min(firstEdit(), ...[...excluded].map(row => targets[row]!.index))
  const removal = exclude(data, targets, excluded)
  for (const index of touched) {
    const message = data.messages[index]!
    if (message.type !== "assistant") continue
    delete message.native
    if (rewritten.has(index) || removal.rewritten.has(index)) detach(message, notes)
    if (message.finish === "tool-calls" && !message.content.some(part => part.type === "tool")) message.finish = "stop"
    if (!message.content.some(part => part.type === "tool" || part.type === "text" && part.text.trim())) removal.dropped.add(index)
  }

  if ([...removal.dropped].some(index => { const message = data.messages[index]!; return message.type === "assistant" && message.snapshot?.files?.length })) {
    notes.add("Files changed by a removed reply keep those changes, and /undo no longer covers them.")
  }
  const insertions = insertionIndexes(data, targets, pending)
  if (disableSummaries(data, Math.min(first, ...[...insertions.keys()].map(index => index - 1)))) {
    notes.add("A summary created after an edited turn was disabled so the corrected history stays in context.")
  }
  const messages: SessionMessageInfo[] = []
  for (let index = 0; index <= data.messages.length; index++) {
    const list = insertions.get(index) ?? []
    let next = index
    while (removal.dropped.has(next)) next++
    for (const [i, entry] of list.entries()) {
      messages.push(inserted(data, index, entry, idBetween(messages.at(-1)?.id, data.messages[next]?.id, BigInt(list.length - i))))
    }
    if (index < data.messages.length && !removal.dropped.has(index)) messages.push(data.messages[index]!)
  }
  if (!messages.length) fail("edit", "Keep at least one turn")
  data.messages = messages
  return { data: parseNative(data), notes: [...notes] }
}
