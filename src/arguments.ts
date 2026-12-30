import { fail } from "./errors"

// Backslashes are path characters, not POSIX shell escapes, and so is an
// apostrophe inside a word: C:\Users\O'Brien\chat.json.
export function tokenize(input: string): string[] {
  const result: string[] = []
  let value = "", quote = "", started = false
  for (const char of input) {
    if (quote) { if (char === quote) quote = ""; else value += char; started = true }
    else if (char === '"' || (char === "'" && !started)) { quote = char; started = true }
    else if (/\s/.test(char)) { if (started) { result.push(value); value = ""; started = false } }
    else { value += char; started = true }
  }
  if (quote) fail("arguments", "Unclosed quoted argument", "$", 2)
  if (started) result.push(value)
  return result
}

export type CommandInput = { kind: "pick" | "paste" | "recover" | "history"; title?: string } | { kind: "file" | "session"; value: string; title?: string }

export function parseArguments(input = ""): CommandInput {
  const tokens = tokenize(input)
  let title: string | undefined
  const positional: string[] = []
  let flags = true
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (flags && token === "--") { flags = false; continue }
    if (flags && token === "--title") {
      if (title !== undefined || !tokens[i + 1]?.trim()) fail("arguments", "--title requires one nonempty value", "$", 2)
      title = tokens[++i]!
    } else if (flags && token.startsWith("--")) fail("arguments", `Unknown option ${token}`, "$", 2)
    else positional.push(token)
  }
  if (!positional.length) return { kind: "pick", title }
  if (positional.length === 1 && ["paste", "recover", "history"].includes(positional[0]!)) return { kind: positional[0] as "paste" | "recover" | "history", title }
  if (positional[0] === "session" && positional.length === 2) return { kind: "session", value: positional[1]!, title }
  if (positional[0] === "session") fail("arguments", "session requires one session ID; use ./session for a file with that name", "$", 2)
  if (positional.length === 1) return { kind: "file", value: positional[0]!, title }
  fail("arguments", 'Usage: /import ["path" | session <id> | paste | history | recover] [--title "Title"]', "$", 2)
}
