import { expect, test } from "bun:test"
import { mkdtemp, writeFile, rm, mkdir } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { readSource, resolveSourcePath } from "../src/sources"

test("file reads enforce size, regular files, UTF-8 and cancellation", async () => {
  const base = join(tmpdir(), "opencode")
  await mkdir(base, { recursive: true })
  const directory = await mkdtemp(join(base, "import-source-"))
  try {
    const path = join(directory, "test file.json")
    await writeFile(path, "\uFEFFhello\r\n")
    expect((await readSource(path)).text).toBe("hello\r\n")
    await expect(readSource(path, { maxBytes: 2 })).rejects.toThrow("limit")
    await expect(readSource(directory)).rejects.toThrow("regular file")
    await writeFile(path, Buffer.from([0xff, 0xfe, 0x00]))
    await expect(readSource(path)).rejects.toThrow("UTF-8")
    await expect(readSource(path, { signal: AbortSignal.abort() })).rejects.toBeDefined()
    expect(resolveSourcePath("~/test.json", directory, directory)).toBe(join(directory, "test.json"))
    expect(resolveSourcePath("test.json", directory)).toBe(join(directory, "test.json"))
  } finally { await rm(directory, { recursive: true, force: true }) }
})
