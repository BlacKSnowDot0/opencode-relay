import { expect, test } from "bun:test"
import { parseNative } from "../src/formats/native"
import { parseDocument } from "../src/formats/detect"
import { fingerprint } from "../src/transfer"
import { ImportError } from "../src/errors"
import { MAX_DEPTH, MAX_MESSAGES } from "../src/limits"
import { nativeFixture } from "./fixtures"

test("invalid native messages stop at the first discriminant without allocating union errors for every record", () => {
  const data = { info: nativeFixture().info, messages: Array.from({ length: 1000 }, () => ({})) }
  try { parseNative(data); throw new Error("accepted") }
  catch (error) {
    expect(error).toBeInstanceOf(ImportError)
    expect((error as ImportError).issues).toEqual([{ code: "message_type", path: "$.messages[0].type", message: "Unsupported native message type or compaction status" }])
  }
})

test("nesting and message limits apply before hashing or schema validation", () => {
  let deep: unknown = 0
  for (let i = 0; i <= MAX_DEPTH; i++) deep = { child: deep }
  expect(() => fingerprint(deep)).toThrow("nesting")
  expect(() => parseNative({ ...nativeFixture(), metadata: deep })).toThrow("nesting")
  expect(() => parseNative({ info: nativeFixture().info, messages: Array.from({ length: MAX_MESSAGES + 1 }, () => ({})) })).toThrow("10000")
})

test.each([1000.5, 1e20, Infinity, NaN])("rejects non-roundtrippable native timestamps: %s", time => {
  const data = nativeFixture()
  data.messages[0]!.time.created = time
  expect(() => parseNative(data)).toThrow()
})

test("JSON numeric overflow is rejected rather than serialized into null", () => {
  const input = JSON.stringify(nativeFixture()).replace('"cost":0.25', '"cost":1e400')
  expect(() => parseDocument(input)).toThrow("finite")
})

test("native diagnostics select the actual message variant", () => {
  const source = nativeFixture()
  const invalid = { ...source, messages: [{ ...source.messages[0], text: 42 }] }
  try { parseNative(invalid); throw new Error("accepted") }
  catch (error) { expect((error as ImportError).issues[0]?.path).toBe("$.messages[0].text") }
})
