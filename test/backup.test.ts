import { afterEach, expect, test } from "bun:test"
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { backupDirectory, Backups } from "../src/backup"
import { nativeFixture } from "./fixtures"

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
async function store() {
  const root = await mkdtemp(join(tmpdir(), "relay-backup-"))
  roots.push(root)
  return new Backups(join(root, "opencode-relay", "backups"))
}
const input = () => ({ sessions: [nativeFixture()], serverID: "local", serverLabel: "Local" })

test("the directory follows XDG_DATA_HOME", () => {
  expect(backupDirectory({ XDG_DATA_HOME: "/data" }, "/home/me")).toBe(join("/data", "opencode-relay", "backups"))
  expect(backupDirectory({}, "/home/me")).toBe(join("/home/me", ".local", "share", "opencode-relay", "backups"))
})

test("a backup is private, readable and unfinished until marked done", async () => {
  const backups = await store()
  expect(await backups.list()).toEqual([])
  const { id, path } = await backups.write({ ...input(), extras: { ses_source: { instructions: [{ key: "a", value: 1 }] } } })
  if (process.platform !== "win32") {
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect((await stat(backups.directory)).mode & 0o777).toBe(0o700)
  }
  expect(await readdir(backups.directory)).toEqual([`${id}.json`])
  expect(await backups.read(id)).toMatchObject({ sessions: [nativeFixture()], extras: { ses_source: { instructions: [{ key: "a", value: 1 }] } } })
  expect(await backups.list()).toEqual([{ id, path, sessionID: "ses_source", title: "Native fixture", serverID: "local", serverLabel: "Local", created: expect.any(Number), done: false }])
  await backups.done(id)
  expect((await backups.list())[0]).toMatchObject({ id, path, done: true })
})

test("IDs cannot leave the backup directory", async () => {
  const backups = await store()
  for (const id of ["../secret", "20260101T000000-0123456789ab/../../x", "", "20260101T000000-0123456789ab.json", undefined as never]) {
    await expect(backups.read(id)).rejects.toThrow("Invalid backup ID")
    await expect(backups.done(id)).rejects.toThrow("Invalid backup ID")
    await expect(backups.discard(id)).rejects.toThrow("Invalid backup ID")
  }
})

test("pruning keeps the newest finished backups and every unfinished one", async () => {
  const backups = await store()
  const open = await backups.write(input())
  const ids: string[] = []
  for (let i = 0; i < 7; i++) {
    const { id } = await backups.write(input())
    ids.push(id)
    await backups.done(id)
  }
  const left = await backups.list()
  expect(left.filter(entry => entry.done)).toHaveLength(5)
  expect(left.find(entry => entry.id === open.id)?.done).toBe(false)
  expect((await readdir(backups.directory)).filter(name => name.endsWith(".done"))).toHaveLength(5)
  const old = "20200101T000000-0123456789ab"
  await writeFile(join(backups.directory, `${old}.json`), "{}")
  await writeFile(join(backups.directory, `${old}.json.tmp`), "{")
  await writeFile(join(backups.directory, "notes.json.tmp"), "")
  await backups.done(old)
  const names = await readdir(backups.directory)
  expect(names.filter(name => name.startsWith(old))).toEqual([])
  expect(names).toContain("notes.json.tmp")
})

test("an unwritable directory or invalid session fails without leaving files", async () => {
  const backups = await store()
  await expect(backups.write({ ...input(), sessions: [] })).rejects.toThrow("Expected the sessions")
  await expect(backups.write({ ...input(), sessions: [{ info: {} }] as never })).rejects.toThrow()
  const file = join(roots.at(-1)!, "file")
  await writeFile(file, "")
  await expect(new Backups(join(file, "backups")).write(input())).rejects.toThrow("nothing was changed")
})
