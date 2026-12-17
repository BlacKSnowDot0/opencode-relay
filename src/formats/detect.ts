import { extname } from "node:path"
import type { Document } from "../types"
import { fail, isRecord } from "../errors"
import { parseTranscript } from "./transcript"
import { parseNative } from "./native"
import { parseMarkdown } from "./markdown"
import { external } from "./external"

export function parseDocument(input: string, filename = "", choice?: number): Document {
  const text = input.replace(/^\uFEFF/, "")
  if (!text.trim()) fail("empty_input", "The transcript is empty")
  const extension = extname(filename).toLowerCase()
  if (extension === ".md" || extension === ".markdown" || (extension !== ".json" && /^\s*#/.test(text))) {
    return { format: "markdown", data: parseTranscript(parseMarkdown(text)) }
  }
  let value: unknown
  try { value = JSON.parse(text) } catch (error) {
    const lines = text.trim().split(/\r?\n/)
    if (extension !== ".jsonl" && !/^\s*\{.*\}\s*\r?\n\s*\{/.test(text)) {
      fail("invalid_json", `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
    }
    value = lines.flatMap((line, i) => {
      if (!line.trim()) return []
      try { return [JSON.parse(line)] }
      catch { fail("invalid_json", `Invalid JSONL at line ${i + 1}`) }
    })
  }
  if (isRecord(value) && "format" in value) return { format: "transcript", data: parseTranscript(value) }
  if (isRecord(value) && "info" in value && "messages" in value) return { format: "native", data: parseNative(value) }
  if (isRecord(value) && Object.keys(value).length === 1 && isRecord(value.data) && "info" in value.data && "messages" in value.data) {
    return { format: "native", data: parseNative(value.data) }
  }
  return external(value, choice) ?? fail("unknown_format", "Expected OpenCode JSON, structured Markdown, Claude Code, Codex or Oh My Pi JSONL, or a ChatGPT export")
}
