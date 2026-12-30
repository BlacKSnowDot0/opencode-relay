import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SessionTransferData } from "@opencode/client"
import { Backups } from "../src/backup"
import { InPlaceEditor } from "../src/in-place"
import { OpenCodeAdapter } from "../src/opencode-adapter"
import { replaceHistory } from "../src/replace"
import { fakeClient } from "./fake-client"
import { destination, nativeFixture } from "./fixtures"

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

function setup() {
  const fake = fakeClient()
  fake.controls.strict = true
  const directory = mkdtempSync(join(tmpdir(), "relay-in-place-"))
  directories.push(directory)
  const backups = new Backups(directory)
  const root = nativeFixture()
  delete root.info.parentID
  root.info.projectID = destination.projectID
  const child = structuredClone(root)
  Object.assign(child.info, { id: "ses_child", parentID: root.info.id, title: "Child" })
  child.messages = child.messages.map(message => ({ ...message, id: `${message.id}_child` }))
  for (const data of [root, child]) fake.sessions.set(data.info.id, structuredClone(data))
  const editor = new InPlaceEditor(new OpenCodeAdapter(fake.client), backups, [1, 1])
  const edited = replaceHistory(root, { 0: "Edited" }).data
  const state = () => [...fake.sessions.values()].sort((a, b) => b.info.id.localeCompare(a.info.id))
  return { ...fake, backups, editor, root, child, edited, state, save: (extra = {}) => editor.save({ original: root, edited, ...extra }) }
}
type Setup = ReturnType<typeof setup>
const text = (data: SessionTransferData | undefined) => (data?.messages[0] as { text?: string } | undefined)?.text

test("a save writes the session and its subagents again and finishes its backup", async () => {
  const t = setup()
  t.controls.instructions[t.root.info.id] = [{ key: "tone", value: "brief" }]
  t.controls.bells[t.child.info.id] = { level: "none" }
  const result = await t.save()
  expect(result.sessionIDs).toEqual([t.root.info.id, t.child.info.id])
  expect(t.state()).toEqual([t.edited, t.child])
  expect(t.controls.instructions[t.root.info.id]).toEqual([{ key: "tone", value: "brief" }])
  expect(t.controls.bells[t.child.info.id]).toEqual({ level: "none" })
  const [backup] = await t.backups.list()
  expect(backup?.done).toBe(true)
  expect((await t.backups.read(backup!.id)).sessions).toEqual([t.root, t.child])
})

const refusals: Array<[string, (t: Setup) => void, string]> = [
  ["a side thread", t => { t.controls.sides.ses_child = [{}] }, "/btw side thread"],
  ["being a side thread", t => { t.controls.sideOf = { mainSessionID: "ses_main" } }, "is a /btw side thread"],
  ["a queued message", t => { t.controls.inbox.ses_child = [{}, {}] }, "2 queued messages"],
  ["an open question", t => { t.controls.forms.ses_source = [{}] }, "waiting for an answer"],
  ["a background job", t => { t.controls.jobs = [{ status: "cancelled" }, { status: "running" }] }, "1 background job "],
  ["an open terminal", t => { t.controls.terminals = [{ status: "running" }] }, "open terminal"],
  ["a reply that never finished", t => { t.controls.unexported.ses_source = [{ id: "msg_z", type: "assistant", agent: "build", model: { providerID: "a", id: "b" }, time: { created: 1 }, content: [{ type: "text", text: "Partial" }] }] }, "never finished"],
  ["a missing parent", t => { t.sessions.get("ses_source")!.info.parentID = t.root.info.parentID = "ses_gone" }, "parent no longer exists"],
  ["an undo that changed files", t => { t.sessions.get("ses_source")!.info.revert = t.root.info.revert = { messageID: "msg_model", files: [{ file: "a", patch: "", additions: 1, deletions: 0, status: "added" }] } as never }, "undo that also changed files"],
]
for (const [name, prepare, message] of refusals) test(`${name} is refused with nothing removed or left behind`, async () => {
  const t = setup()
  prepare(t)
  const before = structuredClone(t.state())
  await expect(t.save()).rejects.toThrow(message)
  await expect(t.editor.check(t.root)).rejects.toThrow(message)
  expect(t.calls.removes).toBe(0)
  expect(t.state()).toEqual(before)
  expect(await t.backups.list()).toEqual([])
})

test("a change after the backup was written still stops the save", async () => {
  for (const change of [
    (t: Setup) => { t.sessions.get("ses_child")!.messages.pop() },
    (t: Setup) => { t.sessions.set("ses_new", { ...structuredClone(t.child), info: { ...t.child.info, id: "ses_new" } }) },
    (t: Setup) => { t.controls.active = true },
    (t: Setup) => { t.controls.inbox.ses_source = [{}] },
  ]) {
    const t = setup()
    const write = t.backups.write.bind(t.backups)
    t.backups.write = async input => { const result = await write(input); change(t); return result }
    await expect(t.save()).rejects.toThrow("changed while it was being saved")
    expect(t.calls.removes).toBe(0)
    expect(await t.backups.list()).toEqual([])
  }
})

test("a server that would not take a session back is found out before removal", async () => {
  const t = setup()
  t.controls.rejectImport = data => data.info.id === "ses_child"
  await expect(t.save()).rejects.toThrow("would not accept the session back, so nothing was changed")
  expect(t.calls.removes).toBe(0)
  expect(t.state()).toEqual([t.root, t.child])
  expect(await t.backups.list()).toEqual([])
})

test("two saves cannot overlap, even from separate editors", async () => {
  const t = setup()
  const other = setup()
  const first = t.save()
  await expect(t.save()).rejects.toThrow("still being saved")
  await expect(other.save()).rejects.toThrow("still being saved")
  await first
  await other.save()
  expect(text(other.sessions.get("ses_source"))).toBe("Edited")
})

test("a removal that fails or loses its response is settled before importing", async () => {
  const t = setup()
  let attempts = 0
  t.controls.beforeRemove = async () => { if (attempts++ === 0) throw new Error("offline") }
  await t.save()
  expect(t.state()).toEqual([t.edited, t.child])

  const refused = setup()
  refused.controls.beforeRemove = async () => { throw Object.assign(new Error("Denied"), { _tag: "UnauthorizedError" }) }
  await expect(refused.save()).rejects.toThrow("original session was restored. Denied")
  expect(refused.state()).toEqual([refused.root, refused.child])
  expect((await refused.backups.list()).map(entry => entry.done)).toEqual([true])
})

test("rolling back never removes a session that something else wrote", async () => {
  const t = setup()
  t.controls.beforeImport = async () => {
    t.controls.beforeImport = undefined
    const foreign = structuredClone(t.root)
    foreign.messages = [{ ...foreign.messages[0]!, text: "Foreign" } as never]
    t.sessions.set(foreign.info.id, foreign)
  }
  const error = await t.save().then(() => undefined, value => value as Error)
  expect(text(t.sessions.get("ses_source"))).toBe("Foreign")
  const [backup] = await t.backups.unfinished()
  expect(error?.message).toContain(backup!.path)
  expect(error?.message).toContain("/import recover")
  // The history is safe, so another edit has to wait until that is resolved.
  await expect(t.editor.save({ original: t.sessions.get("ses_source")!, edited: replaceHistory(t.sessions.get("ses_source")!, { 0: "Again" }).data })).rejects.toThrow("/import recover first")
})

test("an edited session that was already continued is kept when a subagent fails at first", async () => {
  const t = setup()
  let failures = 0
  t.controls.beforeImport = async data => {
    if (data.info.id !== "ses_child" || failures++) return
    t.sessions.get("ses_source")!.messages.push({ id: "msg_next", type: "user", text: "Next", time: { created: 5000 } })
    throw Object.assign(new Error("Rejected"), { _tag: "InvalidRequestError" })
  }
  const result = await t.save()
  expect(result.session.id).toBe("ses_source")
  expect(t.sessions.get("ses_source")!.messages.at(-1)).toMatchObject({ text: "Next" })
  expect(t.sessions.get("ses_child")).toEqual(t.child)
})

test("a saved edit is not reported as failed when only the last lookup fails", async () => {
  const t = setup()
  const { get } = t.client.session
  const done = t.backups.done.bind(t.backups)
  t.backups.done = async id => { await done(id); t.client.session.get = async () => { throw new Error("offline") } }
  expect((await t.save()).session.id).toBe("ses_source")
  t.client.session.get = get
})

test("recovery restores only what is missing", async () => {
  const t = setup()
  const { id } = await t.backups.write({ sessions: [t.root, t.child], serverID: "local" })
  t.sessions.delete("ses_child")
  t.sessions.set("ses_source", structuredClone(t.edited))
  expect(await t.editor.recover(id)).toMatchObject({ restored: 1 })
  expect(t.state()).toEqual([t.edited, t.child])
  expect(await t.backups.unfinished()).toEqual([])

  const orphan = await t.backups.write({ sessions: [t.child], serverID: "local" })
  t.sessions.clear()
  await expect(t.editor.recover(orphan.id)).rejects.toThrow(orphan.path)
  expect(await t.backups.unfinished()).toHaveLength(1)
})
