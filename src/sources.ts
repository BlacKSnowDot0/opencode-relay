import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { homedir } from "node:os"
import { resolve, join } from "node:path"
import { fail, errorMessage } from "./errors"

export const DEFAULT_MAX_BYTES = 10 * 1024 * 1024

export function resolveSourcePath(input: string, cwd = process.cwd(), home = homedir()): string {
  return resolve(cwd, input === "~" ? home : /^~[/\\]/.test(input) ? join(home, input.slice(2)) : input)
}

export function checkSize(text: string, maxBytes = DEFAULT_MAX_BYTES) {
  if (Buffer.byteLength(text, "utf8") > maxBytes) fail("too_large", `Input exceeds the ${maxBytes} byte limit`)
}

export async function readSource(input: string, options: { maxBytes?: number; signal?: AbortSignal; cwd?: string } = {}) {
  const path = resolveSourcePath(input, options.cwd)
  const limit = options.maxBytes ?? DEFAULT_MAX_BYTES
  let file
  try {
    options.signal?.throwIfAborted()
    // Without O_NONBLOCK (absent on Windows), opening a named pipe waits for a writer.
    file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    const stat = await file.stat()
    if (!stat.isFile()) fail("not_file", "Expected a regular file", path, 2)
    if (stat.size > limit) fail("too_large", `File exceeds the ${limit} byte limit`, path)
    const buffer = Buffer.alloc(Math.min(stat.size + 1, limit + 1))
    let total = 0
    while (total < buffer.length) {
      options.signal?.throwIfAborted()
      const { bytesRead } = await file.read(buffer, total, buffer.length - total, null)
      if (!bytesRead) break
      total += bytesRead
    }
    if (total !== stat.size) fail("file_changed", "File changed while reading; retry the import", path)
    let text: string
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, total)) }
    catch { fail("encoding", "Save the transcript as UTF-8", path) }
    return { text, path }
  } catch (error) {
    if (error instanceof Error && (error.name === "ImportError" || error.name === "AbortError")) throw error
    fail("file_read", errorMessage(error), path, 2)
  } finally { await file?.close() }
}
