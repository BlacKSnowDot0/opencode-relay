import { afterAll, beforeAll, expect, test } from "bun:test"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { OpenCode, type SessionMessageInfo, type SessionTransferData } from "@opencode/client"
import { review } from "../src"
import { Backups } from "../src/backup"
import { InPlaceEditor } from "../src/in-place"
import { OpenCodeAdapter } from "../src/opencode-adapter"
import { replaceHistory } from "../src/replace"
import { ascendingID, zeroUsage } from "../src/transfer"
import { startServer } from "./server"

let server: Awaited<ReturnType<typeof startServer>>
let adapter: OpenCodeAdapter
let backups: Backups
let editor: InPlaceEditor
beforeAll(async () => {
  server = await startServer()
  adapter = new OpenCodeAdapter(server.client)
  await adapter.checkVersion()
  await adapter.destination({ directory: server.project }, {})
  backups = new Backups(join(server.directory, "backups"))
  editor = new InPlaceEditor(adapter, backups, [50, 100])
})
afterAll(async () => { await server.stop(); await server.remove() })

const native = { fixture: { itemId: "item_1" } }
const model = { providerID: "fixture", id: "echo" }
const exported = (sessionID: string) => server.client.experimental.session.export({ sessionID })
const sessions = async () => (await server.client.session.list({ limit: 200 })).data.map(session => session.id).sort()
const texts = (data: SessionTransferData) => review({ format: "native", data }).messages.map(row => row.content)
const row = (data: SessionTransferData, content: string) => String(texts(data).indexOf(content))
const gone = (id: string) => expect(server.client.session.get({ sessionID: id })).rejects.toMatchObject({ _tag: "SessionNotFoundError" })
// Everything but the update time, which is when the session was written back.
const comparable = ({ info, messages }: SessionTransferData) => ({ info: { ...info, time: { ...info.time, updated: 0 } }, messages })
async function prompt(sessionID: string, text: string) {
  await server.client.session.prompt({ sessionID, text })
  await server.client.experimental.session.wait({ sessionID }, { signal: AbortSignal.timeout(30000) })
  return JSON.stringify(server.requests.findLast(request => JSON.stringify(request).includes(text))?.messages)
}

// A session with real provider state: reasoning, a local tool call and its result.
async function seed(title: string, parentID?: string): Promise<string> {
  const { project } = await server.client.location.get({ location: { directory: server.project } })
  const now = Date.now() - 10_000, id = ascendingID("ses")
  const ids = Array.from({ length: 5 }, () => ascendingID("msg"))
  const messages: SessionMessageInfo[] = [
    { id: ids[0]!, type: "user", text: `${title}: what is the price?`, time: { created: now }, files: [{ mime: "text/plain", data: "aGVsbG8=", source: { type: "inline" }, name: "note.txt" }] },
    { id: ids[1]!, type: "assistant", agent: "build", model, native, finish: "tool-calls", time: { created: now + 1, completed: now + 2 }, cost: 0.5, tokens: zeroUsage(), content: [
      { type: "reasoning", text: "Read the list", native }, { type: "text", text: "Reading", native },
      { type: "tool", id: "call_1", name: "read", native, time: { created: now + 1, completed: now + 2 }, state: { status: "completed", input: { path: "prices.md" }, metadata: { lines: 1 }, content: [{ type: "text", text: "$19" }] } },
    ] },
    { id: ids[2]!, type: "assistant", agent: "build", model, native, finish: "stop", time: { created: now + 3, completed: now + 4 }, content: [{ type: "text", text: "It costs $19", native }] },
    { id: ids[3]!, type: "idle", outcome: "succeeded", time: { created: now + 5 } },
    { id: ids[4]!, type: "user", text: "Thanks", time: { created: now + 6 } },
  ]
  await server.client.experimental.session.import({
    info: { id, ...(parentID ? { parentID } : {}), projectID: project.id, title, agent: "build", model, cost: 1.25, tokens: { ...zeroUsage(), input: 7 }, outcome: "succeeded", metadata: { keep: { me: true } },
      permissions: [{ action: "edit", resource: "*", effect: "ask" }], time: { created: now, updated: now, busy: now + 1, idle: now + 5, viewed: now + 5 }, location: { directory: server.project } } as SessionTransferData["info"],
    messages, location: { directory: server.project },
  })
  return id
}
async function edit(sessionID: string, change: (data: SessionTransferData) => Parameters<typeof replaceHistory> extends [unknown, ...infer Rest] ? Rest : never, using = editor) {
  const original = await adapter.export(sessionID)
  const { data } = replaceHistory(original, ...change(original))
  return { original, edited: data, result: await using.save({ original, edited: data }) }
}

test("edit, insert, remove and rename keep one session with its ID, tools and provider state", async () => {
  const id = await seed("Prices")
  const before = await sessions()
  const { original, edited } = await edit(id, data => [
    { [row(data, "$19")]: "$29" },
    [{ at: 0, role: "system", content: "Prices changed" }, { at: 1, role: "user", content: "In dollars" }, { at: 1, role: "assistant", content: "Sure" }, { at: texts(data).length, role: "assistant", content: "Anything else?" }],
    "New prices",
  ])
  expect(await sessions()).toEqual(before)
  const saved = await exported(id)
  expect(comparable(saved)).toEqual(comparable(edited))
  expect(saved.info).toMatchObject({ id, title: "New prices", cost: 1.25, metadata: { keep: { me: true } }, permissions: [{ action: "edit" }] })
  expect(texts(saved)).toEqual(["Prices changed", "Prices: what is the price?", "In dollars", "Sure", "Reading", expect.stringContaining("$29"), "It costs $19", "Thanks", "Anything else?"])
  expect(saved.messages.map(m => m.id)).toEqual(saved.messages.map(m => m.id).sort())
  expect(saved.messages.filter(m => original.messages.some(o => o.id === m.id))).toHaveLength(original.messages.length)
  // The untouched reply, and the edited tool's call, keep their provider state.
  expect(saved.messages.find(m => m.id === original.messages[2]!.id)).toEqual(original.messages[2]!)
  expect(saved.messages.find(m => m.id === original.messages[1]!.id)).toMatchObject({ content: [{ native }, { native }, { id: "call_1", native, state: { input: { path: "prices.md" }, metadata: { lines: 1 } } }] })

  // Remove the wrong answer and the tool call; everything else stays native.
  await edit(id, data => [{ [row(data, "It costs $19")]: null, [String(texts(data).findIndex(text => text.includes("$29")))]: null }])
  const trimmed = await exported(id)
  expect(texts(trimmed)).not.toContain("It costs $19")
  expect(JSON.stringify(trimmed)).not.toContain("call_1")
  expect(trimmed.messages.find(m => m.id === original.messages[0]!.id)).toEqual(original.messages[0]!)
  expect(await sessions()).toEqual(before)

  const request = await prompt(id, "Continue the edited session.")
  for (const text of ["Prices changed", "In dollars", "Sure", "Anything else?"]) expect(request).toContain(text)
  expect(request).not.toContain("$19")

  // /undo relies on the inserted IDs sorting before the next prompt.
  const context = await server.client.session.context({ sessionID: id })
  const last = context.findLast(m => m.type === "user")!
  expect(context.filter(m => m.id < last.id).map(m => m.id)).toEqual(context.slice(0, context.indexOf(last)).map(m => m.id))
  await server.client.session.revert.stage({ sessionID: id, messageID: last.id })
  const undone = await prompt(id, "Another direction.")
  expect(undone).toContain("Anything else?")
  expect(undone).not.toContain("Continue the edited session.")
  expect((await backups.list()).every(entry => entry.done)).toBe(true)
}, 60_000)

test("renaming alone does not rewrite the session", async () => {
  const id = await seed("Name")
  const { result } = await edit(id, () => [{}, [], "Renamed"])
  expect(result).toMatchObject({ session: { title: "Renamed" }, sessionIDs: [] })
})

test("subagent sessions, archived ones too, survive an edit of their parent", async () => {
  const id = await seed("Parent")
  const child = await seed("Child", id)
  const other = await seed("Other child", id)
  const grandchild = await seed("Grandchild", child)
  await server.client.session.update({ sessionID: other, archived: true })
  const before = await sessions()
  const family = await Promise.all([child, other, grandchild].map(exported))
  const { result } = await edit(id, data => [{ [row(data, "Thanks")]: "Thank you" }])
  expect(new Set(result.sessionIDs)).toEqual(new Set([id, child, other, grandchild]))
  expect(await sessions()).toEqual(before)
  expect((await Promise.all([child, other, grandchild].map(exported))).map(comparable)).toEqual(family.map(comparable))
  expect(texts(await exported(id))).toContain("Thank you")

  // A session that is itself a child, with a child of its own.
  const parent = await exported(id)
  await edit(child, data => [{ [row(data, "Thanks")]: "Thank you, child" }])
  expect((await exported(child)).info.parentID).toBe(id)
  expect((await exported(grandchild)).info.parentID).toBe(child)
  expect(await exported(id)).toEqual(parent)
  expect(await sessions()).toEqual(before)
})

test("a staged undo and saved instructions are put back", async () => {
  const id = await seed("Undo")
  const boundary = (await exported(id)).messages.at(-1)!.id
  await server.client.session.revert.stage({ sessionID: id, messageID: boundary })
  await server.client.experimental.session.instructions.entry.put({ sessionID: id, key: "tone", value: { be: "brief" } })
  await server.client.experimental.push.session.set({ sessionID: id, level: "none" })
  await edit(id, data => [{ 0: "Edited before the undo" }])
  const saved = await exported(id)
  expect(saved.info.revert?.messageID).toBe(boundary)
  expect(saved.messages.at(-1)?.id).toBe(boundary)
  expect(await server.client.experimental.session.instructions.entry.list({ sessionID: id })).toEqual([{ key: "tone", value: { be: "brief" } }])
  expect((await server.client.experimental.push.get()).sessions[id]).toEqual({ level: "none" })
  await server.client.session.revert.clear({ sessionID: id })
  expect(texts(await exported(id))).toContain("Thanks")
})

test("anything that could not be restored is refused before removal", async () => {
  const id = await seed("Refuse")
  const child = await seed("Child", id)
  const before = await exported(id)
  const attempt = () => edit(id, () => [{ 0: "Never saved" }])
  const side = await server.client.experimental.session.side.create({ sessionID: child, question: "Why?" })
  await server.client.experimental.session.wait({ sessionID: side.id })
  await expect(attempt()).rejects.toThrow('subagent session "Child" has 1 /btw side thread')
  await expect(edit(side.id, () => [{ 0: "Never saved" }])).rejects.toThrow("side thread")
  await server.client.session.remove({ sessionID: side.id })
  const terminal = await server.client.experimental.persistentPty.create({ sessionID: id, args: [], title: "Shell", env: {}, size: { cols: 80, rows: 24 } } as never)
  await expect(attempt()).rejects.toThrow("open terminal")
  await server.client.experimental.persistentPty.remove({ ptyID: terminal.id })
  expect(comparable(await exported(id))).toEqual(comparable(before))
  await attempt()
}, 60_000)

test("a session that changed since it was opened, or a failed backup, removes nothing", async () => {
  const id = await seed("Changed")
  const original = await adapter.export(id)
  const { data: edited } = replaceHistory(original, { 0: "Late edit" })
  await prompt(id, "A turn from elsewhere.")
  const changed = await exported(id)
  await expect(editor.save({ original, edited })).rejects.toThrow("changed while you were editing")
  expect(await exported(id)).toEqual(changed)

  const blocked = new InPlaceEditor(adapter, new Backups(join(server.config, "opencode.json", "backups")), [])
  await expect(edit(id, () => [{ 0: "Unsaved" }], blocked)).rejects.toThrow("could not be backed up")
  expect(await exported(id)).toEqual(changed)
  expect(await readdir(backups.directory)).not.toContainEqual(expect.stringMatching(/tmp$/))
})

// The real server behind a client whose session imports can be made to fail.
function flaky(fail: (data: SessionTransferData, send: () => Promise<unknown>) => Promise<unknown>) {
  const { client } = server
  const session = { ...client.experimental.session, import: async (data: SessionTransferData, options: never) => {
    const send = () => client.experimental.session.import(data as never, options)
    // The rehearsal, while the session still exists, goes through.
    const exists = await client.session.get({ sessionID: data.info.id }).then(() => true, () => false)
    return exists ? send() : fail(data, send)
  } }
  return new OpenCodeAdapter({ ...client, experimental: { ...client.experimental, session } } as never)
}

test("a proxy that would not let the session back in is found out before removal", async () => {
  const id = await seed("Proxied")
  const original = await adapter.export(id)
  const proxy = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const { pathname, search } = new URL(request.url)
    const body = request.method === "GET" ? undefined : await request.text()
    if ((body?.length ?? 0) > 1000) return new Response("Request Entity Too Large", { status: 413 })
    return fetch(new URL(pathname + search, server.url), { method: request.method, headers: { ...server.headers, "content-type": "application/json", "accept-encoding": "identity" }, body })
  } })
  try {
    const proxied = new OpenCodeAdapter(OpenCode.make({ baseUrl: `http://127.0.0.1:${proxy.port}`, headers: server.headers }))
    const { data: edited } = replaceHistory(original, { 0: "Too large" })
    await expect(new InPlaceEditor(proxied, backups, []).save({ original, edited })).rejects.toThrow("would not accept the session back, so nothing was changed")
  } finally { await proxy.stop(true) }
  expect(await exported(id)).toEqual(original)
  expect(await backups.unfinished()).toEqual([])
})

test("a rejected import after removal restores the original and its subagents", async () => {
  const id = await seed("Rollback")
  const child = await seed("Child", id)
  const before = await Promise.all([id, child].map(exported)), listed = await sessions()
  // The server itself rejects the edited history: its first message ID is taken.
  const other = (await exported(await seed("Owner"))).messages[0]!.id
  let imports = 0
  const broken = flaky(async (data, send) => { if (imports++ === 0) data.messages[0]!.id = other; return send() })
  await expect(edit(id, () => [{ 0: "Rejected" }], new InPlaceEditor(broken, backups, [20]))).rejects.toThrow("original session was restored")
  expect((await Promise.all([id, child].map(exported))).map(comparable)).toEqual(before.map(comparable))

  // The edited session arrives, then its subagent cannot be written back.
  let refused = 0
  const partial = flaky(async (data, send) => { if (data.info.id === child && refused++ < 2) throw new Error("offline"); return send() })
  await expect(edit(id, () => [{ 0: "Half saved" }], new InPlaceEditor(partial, backups, [20]))).rejects.toThrow("original session was restored")
  expect((await Promise.all([id, child].map(exported))).map(comparable)).toEqual(before.map(comparable))
  expect((await sessions()).filter(session => listed.includes(session))).toEqual(listed)
  expect(await backups.unfinished()).toEqual([])
})

test("a lost response is reconciled, and a cancel during the save finishes it", async () => {
  const id = await seed("Lost")
  const lossy = flaky(async (_, send) => { await send(); throw new Error("connection lost") })
  await edit(id, () => [{ 0: "Arrived" }], new InPlaceEditor(lossy, backups, [20]))
  expect(texts(await exported(id))[0]).toBe("Arrived")
  const controller = new AbortController()
  const original = await adapter.export(id)
  await editor.save({ original, edited: replaceHistory(original, { 0: "Finished" }).data, signal: controller.signal, onReplace: () => controller.abort() })
  expect(texts(await exported(id))[0]).toBe("Finished")
  controller.abort()
  const again = await adapter.export(id)
  await expect(editor.save({ original: again, edited: replaceHistory(again, { 0: "Cancelled" }).data, signal: controller.signal })).rejects.toThrow()
  expect(texts(await exported(id))[0]).toBe("Finished")
})

test("a crash after removal is recovered from the unfinished backup", async () => {
  const id = await seed("Crash")
  const child = await seed("Child", id)
  await server.client.session.revert.stage({ sessionID: id, messageID: (await exported(id)).messages.at(-1)!.id })
  const before = await Promise.all([id, child].map(exported))
  const offline = flaky(async () => { throw new Error("offline") })
  const error = await edit(id, () => [{ 0: "Lost" }], new InPlaceEditor(offline, backups, [])).then(() => undefined, value => value as Error)
  const [entry] = await backups.unfinished()
  expect(error?.message).toContain(entry!.path)
  await gone(id)
  await gone(child)
  expect(entry).toMatchObject({ sessionID: id, title: "Crash", done: false })
  expect(await editor.recover(entry!.id)).toMatchObject({ session: { id }, restored: 2 })
  expect((await Promise.all([id, child].map(exported))).map(comparable)).toEqual(before.map(comparable))
  expect(await backups.unfinished()).toEqual([])
  expect(await prompt(child, "Continue the child.")).toContain("Thanks")

  // Stopped before anything was removed: recovery leaves the session alone.
  const live = await exported(id)
  const { id: idle } = await backups.write({ sessions: [live], serverID: "test" })
  await expect(edit(id, () => [{ 0: "Blocked" }])).rejects.toThrow("/import recover")
  expect(await editor.recover(idle)).toMatchObject({ restored: 0 })
  expect(await exported(id)).toEqual(live)
})

test("a session whose directory left its project is refused", async () => {
  const id = await seed("Moved")
  const original = await adapter.export(id)
  const moved = new OpenCodeAdapter({ ...server.client, location: { get: async () => ({ directory: server.project, project: { id: "other" } }) } } as never)
  await expect(new InPlaceEditor(moved, backups, []).save({ original, edited: replaceHistory(original, { 0: "No" }).data })).rejects.toThrow("no longer belongs")
  expect(await exported(id)).toEqual(original)
})
