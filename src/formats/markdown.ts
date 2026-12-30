import { fromMarkdown } from "mdast-util-from-markdown"
import type { Transcript } from "../types"
import { fail } from "../errors"

export function parseMarkdown(text: string): Transcript {
  const tree = fromMarkdown(text)
  const turns: Array<{ role: "user" | "assistant"; start: number; body: number }> = []
  let title: string | undefined
  for (const node of tree.children) {
    const start = node.position!.start.offset!
    const end = node.position!.end.offset!
    const raw = text.slice(start, end)
    const role = node.type === "heading" && node.depth === 2 ? /^ {0,3}##[ \t]+(User|Assistant)(?:[ \t]+#+)?[ \t]*$/i.exec(raw) : null
    if (role) {
      const newline = /^(\r\n|\n|\r)/.exec(text.slice(end))?.[0].length ?? 0
      turns.push({ role: role[1]!.toLowerCase() as "user" | "assistant", start, body: end + newline })
    } else if (turns.length === 0) {
      if (node.type === "heading" && node.depth === 1 && /^ {0,3}#[ \t]+/.test(raw) && title === undefined) {
        title = raw.replace(/^ {0,3}#[ \t]+/, "").replace(/[ \t]+#+[ \t]*$/, "").trim()
      } else {
        fail("markdown_preamble", "Only an optional # Title may precede the first ## User or ## Assistant heading", `line ${node.position!.start.line}`)
      }
    }
  }
  if (turns.length === 0) fail("markdown_roles", "Expected top-level ## User or ## Assistant headings")
  return {
    format: "opencode-transcript", version: 1, ...(title ? { title } : {}),
    messages: turns.map((turn, i) => ({ role: turn.role, content: text.slice(turn.body, turns[i + 1]?.start ?? text.length) })),
  }
}
