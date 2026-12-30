import { expect, test } from "bun:test"
import { parseArguments, tokenize } from "../src/arguments"

test("quoted Windows/UNC paths and flags preserve backslashes", () => {
  expect(parseArguments('"C:\\My Files\\a.json" --title "A title"')).toEqual({ kind: "file", value: "C:\\My Files\\a.json", title: "A title" })
  expect(tokenize('"\\\\server\\share\\a.json"')).toEqual(["\\\\server\\share\\a.json"])
  expect(parseArguments("session ses_abc")).toEqual({ kind: "session", value: "ses_abc", title: undefined })
  expect(parseArguments("paste").kind).toBe("paste")
  expect(parseArguments("recover").kind).toBe("recover")
  expect(parseArguments("-- --some.json")).toEqual({ kind: "file", value: "--some.json", title: undefined })
})
test("bad arguments produce useful errors", () => {
  expect(() => parseArguments('"unclosed')).toThrow("Unclosed")
  expect(() => parseArguments("a.json --title")).toThrow("requires")
  expect(() => parseArguments("a.json --unknown")).toThrow("Unknown")
  expect(() => parseArguments("a path.json")).toThrow("Usage")
})
test("history is a command only as a lone positional", () => {
  expect(parseArguments("history")).toEqual({ kind: "history", title: undefined })
  expect(parseArguments('history --title "X"')).toEqual({ kind: "history", title: "X" })
  expect(parseArguments("./history")).toEqual({ kind: "file", value: "./history", title: undefined })
  expect(() => parseArguments("a path.json")).toThrow("history")
})
test("an apostrophe inside an unquoted path is literal", () => {
  expect(parseArguments("C:\\Users\\O'Brien\\chat.json")).toEqual({ kind: "file", value: "C:\\Users\\O'Brien\\chat.json", title: undefined })
  expect(parseArguments("./don't.md --title 'It is'")).toEqual({ kind: "file", value: "./don't.md", title: "It is" })
  expect(tokenize('C:\\"My Files"\\a.json')).toEqual(["C:\\My Files\\a.json"])
  expect(() => tokenize("'unclosed")).toThrow("Unclosed")
})
