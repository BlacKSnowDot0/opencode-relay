import { expect, test } from "bun:test"
import { rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { Plugin } from "@opencode/plugin/tui"
import type { KeymapLayer, KeymapCommand } from "@opencode/plugin/tui/context"
import { setup } from "../src/ui"
import { fakeClient } from "./fake-client"
import { destination, transcript } from "./fixtures"
import type { RecentImport } from "../src/types"
import type { SessionMessageInfo } from "@opencode/client"

function harness() {
  const fake = fakeClient()
  const memory = new Map<string, object>()
  const durable = new Map<string, object>()
  const layers: KeymapLayer[] = []
  const prompts: (string | undefined)[] = []
  const selections: (string | undefined)[] = []
  const selectOptions: any[] = []
  const alerts: string[] = []
  const navigations: string[] = []
  const toasts: Array<{ title?: string; message: string }> = []
  const messages = new Map<string, SessionMessageInfo[]>()
  const viewEvents: string[] = []
  const dialogState = { clears: 0, hold: false, opened: 0 }
  const viewState = { gate: undefined as Promise<void> | undefined, tabs: false }
  let navigationFails = false
  const storage = (map: Map<string, object>, durable = false) => (key: string, { initial }: { initial: object }) => {
    if (!map.has(key)) map.set(key, structuredClone(initial))
    return [map.get(key), (mutation: (draft: object) => void) => {
      if (durable) return Promise.resolve().then(() => mutation(map.get(key)!))
      mutation(map.get(key)!)
    }]
  }
  function navigate(sessionID: string) {
    if (navigationFails) throw new Error("render failed")
    expect(messages.get(sessionID)?.length).toBeGreaterThan(0)
    viewEvents.push("navigate")
    navigations.push(sessionID)
  }
  const held = <T>(value: T) => { dialogState.opened++; return dialogState.hold ? new Promise<T>(() => {}) : Promise.resolve(value) }
  const context = {
    client: fake.client, options: {}, location: destination.location,
    storage: { memory: storage(memory), store: storage(durable, true) },
    keymap: { layer: (factory: () => KeymapLayer) => layers.push(factory()) },
    data: { session: {
      invalidate() { viewEvents.push("info.invalidate") }, get() {},
      async sync() { viewEvents.push("info.sync") },
      message: {
        list: (id: string) => messages.get(id) ?? [],
        invalidate() { viewEvents.push("messages.invalidate") },
        async sync(id: string) { await viewState.gate; messages.set(id, structuredClone(fake.sessions.get(id)!.messages)); viewEvents.push("messages.sync") },
      },
      pending: { invalidate() {}, async sync() {} },
    }, location: { default: () => destination.location } },
    ui: {
      dialog: {
        select: (options: any) => { selectOptions.push(options); return held(selections.shift()) },
        prompt: () => held(prompts.shift()),
        alert: (options: any) => { alerts.push(options.message); return held(undefined) },
        clear() { dialogState.clears++ },
      },
      toast: { show: (toast: typeof toasts[number]) => toasts.push(toast) },
      tabs: { enabled: () => viewState.tabs, focus: (id: string) => { navigate(id); return true } }, model: { current: () => ({ providerID: "fixture", modelID: "echo" }) },
      router: { current: () => ({ type: "home" }), navigate: ({ sessionID }: { sessionID: string }) => navigate(sessionID) },
    },
  } as unknown as Plugin.Context
  const cleanup = setup(context)
  const command = layers[0]!.commands![0] as KeymapCommand
  return { ...fake, context, cleanup, command, layers, prompts, selections, selectOptions, alerts, navigations, toasts, memory, durable, messages, viewEvents, viewState, dialogState, failNavigation: () => { navigationFails = true } }
}

test("TUI adds and revises a system update before an existing tool result", async () => {
  const ui = harness()
  ui.selections.push("9", "before", "system", "9", "edit", "10", "edit", "save")
  ui.prompts.push("Price list", "Updated price list", "Pro: $29 / month")
  await ui.layers[0]!.commands![2]!.run("examples/pricing.json")
  const session = [...ui.sessions.values()].at(-1)!
  expect(session.messages).toHaveLength(31)
  expect(session.messages[9]).toMatchObject({ type: "system", text: "Updated price list" })
  expect(JSON.stringify(session.messages[10])).toContain("Pro: $29")
  ui.cleanup()
})

test("TUI can edit a tool result without losing the end of the conversation", async () => {
  const ui = harness()
  ui.selections.push("9", "edit", "save")
  ui.prompts.push("Pro: $29 / month")
  await ui.layers[0]!.commands![2]!.run("examples/pricing.json")
  expect(ui.calls.imports).toBe(1)
  const session = [...ui.sessions.values()].at(-1)!
  expect(session.messages).toHaveLength(30)
  expect(JSON.stringify(session.messages[9])).toContain("Pro: $29")
  expect(session.messages.at(-1)).toMatchObject({ text: "Add a Spanish version." })
})

test("TUI edit mode renames, revises and excludes turns before saving", async () => {
  const ui = harness()
  ui.prompts.push(JSON.stringify(transcript), "Revised", "Edited question")
  ui.selections.push("rename", "0", "edit", "1", "exclude", "save")
  await ui.layers[0]!.commands![2]!.run("paste")
  expect(ui.calls.imports).toBe(1)
  const session = [...ui.sessions.values()].at(-1)!
  expect(session.info.title).toBe("Revised")
  expect(session.messages).toHaveLength(1)
  expect(session.messages[0]).toMatchObject({ text: "Edited question" })
})

test("home-screen paste uses real role conversion, navigates, and does not prompt a model", async () => {
  const ui = harness()
  ui.prompts.push(JSON.stringify(transcript, null, 2))
  await ui.command.run("paste")
  expect(ui.calls.imports).toBe(1)
  expect(ui.calls.prompts).toBe(0)
  expect(ui.navigations).toHaveLength(1)
  expect(ui.viewEvents.indexOf("messages.invalidate")).toBeLessThan(ui.viewEvents.indexOf("messages.sync"))
  expect(ui.viewEvents.indexOf("messages.sync")).toBeLessThan(ui.viewEvents.indexOf("navigate"))
  expect(ui.toasts.at(-1)?.title).toBe("Imported")
  expect(ui.layers[0]!.commands![0]!.slash).toEqual({ name: "import", arguments: true })
  ui.cleanup()
})

test.each([false, true])("import awaits message cache refresh before navigation (tabs=%s)", async tabs => {
  const ui = harness()
  ui.viewState.tabs = tabs
  let release!: () => void
  ui.viewState.gate = new Promise(r => { release = r })
  ui.prompts.push(JSON.stringify(transcript))
  const running = ui.command.run("paste")
  while (!ui.viewEvents.includes("info.sync")) await Bun.sleep(1)
  expect(ui.navigations).toHaveLength(0)
  release()
  await running
  expect(ui.navigations).toHaveLength(1)
  expect(ui.messages.get(ui.navigations[0]!)?.map(m => m.type)).toEqual(["user", "assistant"])
  ui.cleanup()
})

test("hot reload closes an owned dialog and settles even a non-settling host promise", async () => {
  const ui = harness()
  ui.dialogState.hold = true
  const running = ui.command.run("paste")
  while (ui.dialogState.opened === 0) await Bun.sleep(1)
  ui.cleanup()
  await running
  expect(ui.dialogState.clears).toBe(1)
  expect(ui.calls.imports).toBe(0)
})

test("cancellation during cache refresh cannot navigate a stale generation", async () => {
  const ui = harness()
  let release!: () => void
  ui.viewState.gate = new Promise(r => { release = r })
  ui.prompts.push(JSON.stringify(transcript))
  const running = ui.command.run("paste")
  while (!ui.viewEvents.includes("info.sync")) await Bun.sleep(1)
  ui.cleanup()
  await running
  release()
  await Promise.resolve()
  expect(ui.navigations).toHaveLength(0)
  expect(ui.dialogState.clears).toBe(0)
})

test("picker cancellation persists nothing and a disposed command is inert", async () => {
  const ui = harness()
  ui.selections.push(undefined)
  await ui.command.run()
  ui.cleanup()
  await ui.command.run("paste")
  expect(ui.calls.imports).toBe(0)
})

test("existing-session picker imports selected source as an independent session", async () => {
  const ui = harness()
  ui.prompts.push(JSON.stringify(transcript))
  await ui.command.run("paste")
  const sourceID = ui.navigations[0]!
  ui.selections.push("session", sourceID)
  await ui.command.run()
  expect(ui.calls.imports).toBe(2)
  expect(ui.navigations[1]).not.toBe(sourceID)
  expect(ui.sessions.has(sourceID)).toBe(true)
  expect(ui.calls.lists).toHaveLength(1)
  ui.cleanup()
})

test("a navigation failure reports the successful import and destination", async () => {
  const ui = harness()
  ui.failNavigation()
  ui.prompts.push(JSON.stringify(transcript))
  await ui.command.run("paste")
  expect(ui.calls.imports).toBe(1)
  expect(ui.toasts.at(-1)?.title).toBe("Imported")
  expect(ui.toasts.at(-1)?.message).toContain("/sessions")
  ui.cleanup()
})

test("double submission and reload cleanup do not start extra imports", async () => {
  const ui = harness()
  let release!: () => void
  const waiting = new Promise<void>(r => { release = r })
  ui.controls.beforeImport = () => waiting
  ui.prompts.push(JSON.stringify(transcript))
  const first = ui.command.run("paste")
  await ui.command.run("paste")
  // Wait until the first command actually reaches the mocked persistence boundary.
  while (ui.calls.imports === 0) await Bun.sleep(1)
  ui.cleanup()
  const secondCleanup = setup(ui.context)
  release()
  await first
  expect(ui.calls.imports).toBe(1)
  expect(ui.navigations).toHaveLength(0)
  expect((ui.memory.get("ui") as { busy: boolean }).busy).toBe(false)
  secondCleanup()
})

type Ui = ReturnType<typeof harness>
const storedHistory = (ui: Ui) => (ui.durable.get("history-v1") as { entries: Record<string, RecentImport> }).entries
async function openHistory(ui: Ui) {
  const before = ui.selectOptions.length
  ui.dialogState.hold = true
  const running = ui.command.run("history")
  while (ui.selectOptions.length === before) await Bun.sleep(1)
  return { running, options: ui.selectOptions.at(-1)! }
}

test("history appears in the menu only after an import and records its origin", async () => {
  const ui = harness()
  ui.selections.push(undefined)
  await ui.command.run()
  expect(ui.selectOptions.at(-1)!.options.some((option: any) => option.value === "history")).toBe(false)
  ui.prompts.push(JSON.stringify(transcript))
  await ui.command.run("paste")
  ui.selections.push(undefined)
  await ui.command.run()
  expect(ui.selectOptions.at(-1)!.options).toContainEqual({ title: "Recent imports", value: "history", description: "Reopen or repeat previous imports" })
  const entries = Object.values(storedHistory(ui))
  expect(entries).toHaveLength(1)
  expect(entries[0]!.source).toEqual({ kind: "paste" })
  expect(entries[0]!.sessionID).toBe(ui.navigations[0]!)
  expect(entries[0]!.title).toBe("Fixture")
  expect(entries[0]!.count).toBe(2)
  ui.cleanup()
})

test("history opens the recorded session without importing again", async () => {
  const ui = harness()
  ui.prompts.push(JSON.stringify(transcript))
  await ui.command.run("paste")
  const entry = Object.values(storedHistory(ui))[0]!
  ui.selections.push(entry.operationID)
  await ui.command.run("history")
  expect(ui.calls.imports).toBe(1)
  expect(ui.navigations).toHaveLength(2)
  expect(ui.navigations[1]).toBe(entry.sessionID)
  ui.cleanup()
})

test("history reports a session that no longer exists", async () => {
  const ui = harness()
  ui.prompts.push(JSON.stringify(transcript))
  await ui.command.run("paste")
  const entry = Object.values(storedHistory(ui))[0]!
  ui.sessions.delete(entry.sessionID)
  ui.selections.push(entry.operationID)
  await ui.command.run("history")
  expect(ui.navigations).toHaveLength(1)
  expect(ui.alerts.at(-1)).toContain("is no longer on this server")
  expect(ui.alerts.at(-1)).toContain(entry.sessionID)
  ui.cleanup()
})

test("Ctrl+D removes a history entry without touching the session", async () => {
  const ui = harness()
  ui.prompts.push(JSON.stringify(transcript))
  await ui.command.run("paste")
  const entry = Object.values(storedHistory(ui))[0]!
  const { running, options } = await openHistory(ui)
  options.actions.find((action: any) => action.bind === "ctrl+d").onTrigger(entry.operationID)
  await running
  expect(Object.keys(storedHistory(ui))).toHaveLength(0)
  expect(ui.sessions.has(entry.sessionID)).toBe(true)
  expect(ui.navigations).toHaveLength(1)
  ui.cleanup()
})

test("Ctrl+R repeats a file import from its recorded path", async () => {
  const ui = harness()
  const file = join(tmpdir(), `opencode-import-history-${process.pid}.json`)
  await writeFile(file, JSON.stringify(transcript))
  try {
    await ui.command.run(`"${file}"`)
    const entry = Object.values(storedHistory(ui))[0]!
    const { running, options } = await openHistory(ui)
    options.actions.find((action: any) => action.bind === "ctrl+r").onTrigger(entry.operationID)
    await running
    expect(ui.calls.imports).toBe(2)
    expect(ui.navigations).toHaveLength(2)
    expect(ui.navigations[0]).not.toBe(ui.navigations[1])
    const entries = Object.values(storedHistory(ui))
    expect(entries).toHaveLength(2)
    for (const item of entries) expect(item.source).toEqual({ kind: "file", path: resolve(file) })
  } finally { await rm(file, { force: true }) }
  ui.cleanup()
})

test("a session copy records its source session and Ctrl+R repeats the copy", async () => {
  const ui = harness()
  ui.prompts.push(JSON.stringify(transcript))
  await ui.command.run("paste")
  const sourceID = ui.navigations[0]!
  // A source ID typed with surrounding whitespace is exported and recorded trimmed.
  ui.selections.push("session", ` ${sourceID} `)
  await ui.command.run()
  expect(ui.calls.imports).toBe(2)
  const copied = Object.values(storedHistory(ui)).sort((a, b) => b.importedAt - a.importedAt)[0]!
  expect(copied.source).toEqual({ kind: "session", sessionID: sourceID })
  expect(copied.sessionID).not.toBe(sourceID)
  const { running, options } = await openHistory(ui)
  options.actions.find((action: any) => action.bind === "ctrl+r").onTrigger(copied.operationID)
  // A session copy has normalization notes; let their dialog settle.
  ui.dialogState.hold = false
  await running
  expect(ui.calls.imports).toBe(3)
  expect(Object.values(storedHistory(ui))).toHaveLength(3)
  ui.cleanup()
})

test("Ctrl+R on a paste import explains that it cannot be repeated", async () => {
  const ui = harness()
  ui.prompts.push(JSON.stringify(transcript))
  await ui.command.run("paste")
  const entry = Object.values(storedHistory(ui))[0]!
  const { running, options } = await openHistory(ui)
  options.actions.find((action: any) => action.bind === "ctrl+r").onTrigger(entry.operationID)
  expect(ui.calls.imports).toBe(1)
  expect(ui.toasts.at(-1)?.message).toContain("cannot be repeated")
  ui.cleanup()
  await running
})

test("recovery records the recovered import in history", async () => {
  const ui = harness()
  ui.controls.loseResponse = true
  ui.controls.beforeImport = () => { ui.controls.beforeExport = async () => { throw new Error("offline") }; return Promise.resolve() }
  ui.prompts.push(JSON.stringify(transcript))
  await ui.command.run("paste")
  expect(ui.toasts.at(-1)?.title).toBe("Import failed")
  const pending = (ui.durable.get("pending-v1") as { entries: Record<string, { operationID: string; sessionID: string }> }).entries
  expect(Object.keys(pending)).toHaveLength(1)
  const operationID = Object.keys(pending)[0]!
  const sessionID = pending[operationID]!.sessionID
  ui.controls.beforeExport = undefined
  ui.controls.loseResponse = false
  ui.cleanup()
  const again = setup(ui.context)
  ui.selections.push(operationID)
  await ui.layers[1]!.commands![0]!.run("recover")
  const entries = Object.values(storedHistory(ui))
  expect(entries).toHaveLength(1)
  expect(entries[0]!.sessionID).toBe(sessionID)
  again()
})

