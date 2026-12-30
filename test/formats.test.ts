import { describe, expect, test } from "bun:test"
import { parseDocument } from "../src/formats/detect"
import { parseTranscript } from "../src/formats/transcript"
import { parseMarkdown } from "../src/formats/markdown"
import { ImportError } from "../src/errors"
import { nativeFixture, transcript } from "./fixtures"

describe("portable format", () => {
  test("preserves exact text, BOM, role order, timestamps", () => {
    const data = { ...transcript, messages: [...transcript.messages, { role: "assistant" as const, content: "\r\n```js\r\nx()\r\n```\r\n", timestamp: "2026-10-19T12:00:00+02:00" }] }
    expect(parseDocument("\uFEFF" + JSON.stringify(data)).data).toEqual(data)
  })
  test.each([
    [{ ...transcript, version: 2 }, "$.version"],
    [{ ...transcript, messages: [] }, "$.messages"],
    [{ ...transcript, messages: [{ role: "system", content: "x" }] }, "$.messages[0].role"],
    [{ ...transcript, messages: [{ role: "user", content: [] }] }, "$.messages[0].content"],
    [{ ...transcript, messages: [{ role: "user", content: "x", timestamp: "2026-02-30T12:00:00Z" }] }, "$.messages[0].timestamp"],
    [{ ...transcript, model: "native-only-field" }, "$.model"],
  ])("rejects malformed authoring fields with paths", (value, path) => {
    try { parseTranscript(value); throw new Error("accepted") }
    catch (error) { expect(error).toBeInstanceOf(ImportError); expect((error as ImportError).issues.some(issue => issue.path === path)).toBe(true) }
  })
  test("never guesses a broken JSON document is Markdown", () => {
    expect(() => parseDocument('{"format":')).toThrow("Invalid JSON")
    expect(() => parseDocument("# title", "bad.json")).toThrow("Invalid JSON")
  })
})

describe("native format", () => {
  test("accepts native and exactly one HTTP wrapper", () => {
    const data = nativeFixture()
    expect(parseDocument(JSON.stringify(data))).toEqual({ format: "native", data })
    expect(parseDocument(JSON.stringify({ data }))).toEqual({ format: "native", data })
    expect(() => parseDocument(JSON.stringify({ data: { data } }))).toThrow()
  })
  test("rejects duplicate IDs and unknown native variants", () => {
    const data = nativeFixture()
    data.messages[1]!.id = data.messages[0]!.id
    expect(() => parseDocument(JSON.stringify(data))).toThrow("Duplicate message ID")
    expect(() => parseDocument(JSON.stringify({ ...data, messages: [{ type: "future" }] }))).toThrow()
  })
  test("accepts additive fields from newer and older 2.x releases while rejecting root envelope extras", () => {
    const data = nativeFixture()
    const extended = {
      info: { ...data.info, futureInfoFlag: true, revert: { messageID: "msg_user", files: [{ file: "a.ts", patch: "", additions: 1, deletions: 0, status: "modified", more: true }] } },
      messages: [
        { ...data.messages[0]!, futureUserField: "ok" },
        { ...data.messages[1]!, providerState: { legacy: true }, futureAssistantField: 123 },
        ...data.messages.slice(2),
      ],
    }
    expect(parseDocument(JSON.stringify(extended)).format).toBe("native")
    expect(() => parseDocument(JSON.stringify({ ...data, extraRoot: true }))).toThrow()
  })
})

describe("Markdown", () => {
  test("uses only root role headings and preserves code, indentation and CRLF", () => {
    const body = "Before\r\n\r\n```md\r\n## Assistant\r\n```\r\n\r\n    ## User\r\n\r\n> ## Assistant\r\n\r\n\\## User\r\n"
    const text = `# Title\r\n\r\n## User\r\n${body}## Assistant\r\nDone\r\n`
    expect(parseMarkdown(text)).toEqual({ format: "opencode-transcript", version: 1, title: "Title", messages: [{ role: "user", content: body }, { role: "assistant", content: "Done\r\n" }] })
  })
  test("accepts closed ATX role headings like closed titles", () => {
    expect(parseMarkdown("# Title #\n\n## User ##\nHi\n## Assistant #\t\nDone").messages).toEqual([{ role: "user", content: "Hi\n" }, { role: "assistant", content: "Done" }])
    expect(parseMarkdown("## User\n## User#\nHi").messages).toHaveLength(1)
  })
  test("rejects unsupported preambles rather than losing content", () => {
    expect(() => parseMarkdown("Forgotten text\n\n## User\nhi")).toThrow("precede")
    expect(() => parseMarkdown("# Title")).toThrow("Expected top-level")
  })
})
