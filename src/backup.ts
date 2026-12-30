import { randomBytes } from "node:crypto"
import { chmod, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import type { SessionTransferData } from "@opencode/client"
import { errorMessage, fail, isRecord } from "./errors"
import { parseNative } from "./formats/native"

const ID = /^\d{8}T\d{6}-[0-9a-f]{12}$/
const KEEP = 5
const DAY_MS = 86_400_000
const KEEP_MS = 30 * DAY_MS
const createdAt = (id: string) => Date.parse(id.slice(0, 15).replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)$/, "$1-$2-$3T$4:$5:$6Z"))

// Session state that OpenCode removes with a session and leaves out of its export.
export interface SessionExtras {
  instructions?: Array<{ key: string; value: unknown }>
  bell?: unknown
  deviceBells?: Array<{ deviceID: string; bell: unknown }>
}

export interface BackupInput {
  /** The original root session first, then its descendants, parents first. */
  sessions: SessionTransferData[]
  serverID: string
  serverLabel?: string
  extras?: Record<string, SessionExtras>
}

export interface BackupInfo {
  id: string
  path: string
  sessionID: string
  title: string
  serverID: string
  serverLabel?: string
  created: number
  done: boolean
}

export function backupDirectory(env: Record<string, string | undefined> = process.env, home = homedir()): string {
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode-relay", "backups")
}

// Originals of sessions that are being replaced. A backup stays unfinished until
// its session is verified, and only finished ones are ever pruned.
export class Backups {
  constructor(readonly directory = backupDirectory()) {}

  private path(id: string) {
    if (typeof id !== "string" || !ID.test(id)) fail("backup", "Invalid backup ID")
    return join(this.directory, `${id}.json`)
  }

  async write(input: BackupInput): Promise<{ id: string; path: string }> {
    if (!isRecord(input) || !Array.isArray(input.sessions) || !input.sessions.length || typeof input.serverID !== "string") fail("backup", "Expected the sessions to back up and their server")
    const root = input.sessions.map(session => parseNative(session))[0]!
    const created = Date.now()
    const id = `${new Date(created).toISOString().slice(0, 19).replace(/[-:]/g, "")}-${randomBytes(6).toString("hex")}`
    const path = this.path(id)
    const text = JSON.stringify({
      version: 1, id, created, sessionID: root.info.id, title: root.info.title ?? "Untitled",
      serverID: input.serverID, serverLabel: input.serverLabel, extras: input.extras, sessions: input.sessions,
    })
    const temporary = `${path}.tmp`
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      await chmod(this.directory, 0o700)
      const file = await open(temporary, "wx", 0o600)
      try {
        await file.writeFile(text)
        await file.sync()
      } finally { await file.close() }
      await rename(temporary, path)
      await this.syncDirectory()
      if (await readFile(path, "utf8") !== text) fail("backup", "The backup does not match what was written")
    } catch (error) {
      await Promise.allSettled([rm(temporary, { force: true }), rm(path, { force: true })])
      fail("backup", `The original could not be backed up, so nothing was changed: ${errorMessage(error)}`)
    }
    return { id, path }
  }

  async read(id: string): Promise<BackupInfo & { sessions: SessionTransferData[]; extras: Record<string, SessionExtras> }> {
    const path = this.path(id)
    let value: unknown
    try { value = JSON.parse(await readFile(path, "utf8")) }
    catch (error) { fail("backup", `Cannot read the backup at ${path}: ${errorMessage(error)}`) }
    if (!isRecord(value) || value.id !== id || !Array.isArray(value.sessions) || !value.sessions.length) fail("backup", `Unexpected backup contents at ${path}`)
    return {
      id, path, created: Number(value.created), sessionID: String(value.sessionID), title: String(value.title), serverID: String(value.serverID),
      ...(typeof value.serverLabel === "string" ? { serverLabel: value.serverLabel } : {}),
      done: (await this.names()).includes(`${id}.done`),
      sessions: value.sessions.map(session => parseNative(session)),
      extras: (value.extras ?? {}) as Record<string, SessionExtras>,
    }
  }

  // Makes the rename itself survive a power loss. Windows cannot sync a directory.
  private async syncDirectory() {
    try {
      const directory = await open(this.directory, "r")
      try { await directory.sync() } finally { await directory.close() }
    } catch { /* unsupported */ }
  }

  private async names(): Promise<string[]> {
    try { return await readdir(this.directory) }
    catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return []; throw error }
  }

  /** Newest first. Unreadable files are left out, and left in place. */
  async list(): Promise<BackupInfo[]> { return this.load(() => true) }

  async unfinished(): Promise<BackupInfo[]> { return this.load(done => !done) }

  private async load(wanted: (done: boolean) => boolean): Promise<BackupInfo[]> {
    const names = new Set(await this.names())
    const ids = [...names].filter(name => name.endsWith(".json")).map(name => name.slice(0, -5)).filter(id => ID.test(id) && wanted(names.has(`${id}.done`)))
    const entries = await Promise.all(ids.sort().reverse().map(async id => {
      try { const { sessions: _, extras: __, ...info } = await this.read(id); return [info] } catch { return [] }
    }))
    return entries.flat()
  }

  async done(id: string): Promise<void> {
    this.path(id)
    await writeFile(join(this.directory, `${id}.done`), "", { mode: 0o600 })
    try { await this.prune() } catch { /* retried with the next backup */ }
  }

  /** Drop a backup whose operation stopped before it changed anything. */
  async discard(id: string): Promise<void> {
    await rm(this.path(id), { force: true })
  }

  private async prune(now = Date.now()) {
    const names = await this.names()
    // Left by a crash while a backup was being written, before anything was removed.
    for (const name of names) {
      const id = name.slice(0, -9)
      if (name.endsWith(".json.tmp") && ID.test(id) && now - createdAt(id) > DAY_MS) await rm(join(this.directory, name), { force: true })
    }
    const done = names.filter(name => name.endsWith(".done")).map(name => name.slice(0, -5)).filter(id => ID.test(id)).sort().reverse()
    for (const [index, id] of done.entries()) {
      if (index < KEEP && now - createdAt(id) < KEEP_MS) continue
      await rm(this.path(id), { force: true })
      await rm(join(this.directory, `${id}.done`), { force: true })
    }
  }
}
