import { expect, test } from "bun:test"
import { mkdtemp, writeFile, rm, mkdir, symlink } from "node:fs/promises"
import { truncateSync } from "node:fs"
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

test("reads follow symlinks and reject files that shrink while reading", async () => {
  const directory = await mkdtemp(join(tmpdir(), "import-source-"))
  try {
    const path = join(directory, "chat.md")
    await writeFile(path, "x".repeat(1000))
    if (process.platform !== "win32") {
      await symlink(path, join(directory, "link.md"))
      expect((await readSource(join(directory, "link.md"))).text).toHaveLength(1000)
    }
    let checks = 0
    const signal = { throwIfAborted() { if (++checks === 2) truncateSync(path, 10) } } as AbortSignal
    await expect(readSource(path, { signal })).rejects.toThrow("changed while reading")
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test.skipIf(process.platform === "win32")("a named pipe is rejected instead of blocking forever", async () => {
  const directory = await mkdtemp(join(tmpdir(), "import-source-"))
  try {
    const path = join(directory, "pipe")
    expect(Bun.spawnSync(["mkfifo", path]).exitCode).toBe(0)
    const child = Bun.spawn([process.execPath, "src/validate-cli.ts", "validate", path], { stdout: "ignore", stderr: "pipe", timeout: 3000 })
    expect(await new Response(child.stderr).text()).toContain("regular file")
    expect(await child.exited).toBe(2)
  } finally { await rm(directory, { recursive: true, force: true }) }
})
