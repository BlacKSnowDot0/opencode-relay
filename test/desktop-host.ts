import { readFileSync } from "node:fs"
import { join } from "node:path"
import plugin from "../src/server"

function signal() {
  const listeners: Function[] = []
  let version = 0
  return {
    Connect(fn: Function) { listeners.push(fn) },
    Fire(...args: any[]) { version++; return Promise.all(listeners.map(fn => fn(...args))) },
    Version: () => version,
  }
}

// Load exactly the CommonJS source that the GUI host gets. No Node imports
// in the window/app halves; mock just the host services and frame scheduler.
export function desktop(directory: string, services: Record<string, any> = {}, pace = 1000) {
  const commands: Record<string, any> = {}, dialogs: Record<string, any> = {}, menu: Record<string, any> = {}
  const stores: Record<string, any> = {}, signals: Record<string, ReturnType<typeof signal>> = {}
  const errors: string[] = [], opened: any[] = [], editors: any[] = [], choices: string[] = [], toasts: string[] = []
  const tabs: Array<{ id: string; kind: string; server: string; sessionId: string }> = []
  function store(name: string, initial: any) {
    if (!(name in stores)) stores[name] = initial
    const Changed = signals[name] ??= signal()
    return { Changed, Get: () => structuredClone(stores[name]), Set: (v: any) => { stores[name] = structuredClone(v); return Changed.Fire(v) } }
  }
  const host = {
    Store: { Value: store, Memory: store },
    System: { RandomId: () => crypto.randomUUID(), Now: Date.now },
    Sessions: { Routed: () => null, Get: () => null, RoutedChanged: signal() },
    Servers: { Current: () => "local", List: () => [{ key: "local", name: "Local", isLocal: true }], Endpoint: () => null },
    Models: { Changed: signal() },
    Composer: { Active: () => false, Model: () => null },
    Tabs: {
      List: () => tabs.slice(),
      Open(spec: any) {
        opened.push(spec)
        let tab = tabs.find(tab => tab.server === spec.server && tab.sessionId === spec.sessionId)
        if (!tab) tabs.push(tab = { id: crypto.randomUUID(), kind: "session", server: spec.server, sessionId: spec.sessionId })
        return tab.id
      },
      Close(id: string) { const i = tabs.findIndex(tab => tab.id === id); if (i >= 0) tabs.splice(i, 1) },
      Move(id: string, index: number) { const i = tabs.findIndex(tab => tab.id === id); tabs.splice(index - 1, 0, ...tabs.splice(i, 1)) },
    },
    Toast: { Info: (text: string) => toasts.push(text), Success: (text: string) => toasts.push(text), Show: () => ({ Dismiss() {} }), Error: (...args: string[]) => errors.push(args.join(": ")) },
    Dialog: { SelectAsync: () => choices.shift(), PromptAsync: (): string | undefined => undefined, AlertAsync() {}, Close() {}, Open() {} },
    ...services,
  }
  const ctx = {
    id: "opencode-import", options: {}, services: host, GetService: (key: string) => (host as any)[key],
    CreateSignal: signal, Disposing: signal(), FocusChanged: signal(),
    CreateEditor() {
      let value = ""
      const editor = { Focus() {}, Text: () => value, SetText: (v: string) => { value = v }, Version: () => 1 }
      editors.push(editor)
      return editor
    },
    AddCommand(spec: any) { commands[spec.id] = spec },
    AddDialog(spec: any) { dialogs[spec.id] = spec },
    AddMenubarItem(spec: any) { menu[spec.id] = spec },
    AddSlot() {},
  }
  function load(id: string): any {
    if (id === "@opencode/plugin") return { defineWindow: (fn: Function) => fn(ctx), defineApp: (fn: Function) => fn(ctx) }
    if (id === "@opencode/ui") return new Proxy({}, { get: () => (props: any, children: any) => ({ props, children }) })
    if (!/^\.\/[a-z-]+$/.test(id)) throw Error(`Unknown host import: ${id}`)
    const mod = { exports: {} }
    const source = readFileSync(join(directory, id + ".js"), "utf8")
    new Function("module", "require", "task", source)(mod, load, { delay() {}, wait: (s: number) => Bun.sleep(s * pace) })
    return mod.exports
  }
  load("./app")
  load("./init")
  return { commands, dialogs, menu, stores, errors, opened, editors, choices, toasts, tabs, host, load, ctx }
}

// The behavior of OpenCode 2.7.0 that in-place editing depends on, observed on a
// real server: deletion cascades, import needs the parent, drops a staged undo,
// restamps `updated`, and validates before it reports a conflict.
export async function opencode(initial: any[]) {
  let rpc: Record<string, (input: unknown) => Promise<any>> = {}
  await (plugin as any).setup({ options: {}, rpc: { register: (_: unknown, handlers: typeof rpc) => { rpc = handlers } } })
  const sessions = new Map<string, any>(initial.map(data => [data.info.id, structuredClone(data)]))
  const instructions: Record<string, Array<{ key: string; value: unknown }>> = {}
  const lists: Record<string, any[]> = {}, active: Record<string, object> = {}
  const log: string[] = []
  const hooks: { before?: (call: string, body: any) => any; after?: (call: string) => any } = {}
  const missing = (id: string) => ({ ok: false, status: 404, json: { _tag: "SessionNotFoundError", message: `Session not found: ${id}` } })
  const reply = (json?: unknown) => ({ ok: true, status: json === undefined ? 204 : 200, json })
  function remove(id: string) {
    for (const { info } of [...sessions.values()]) if (info.parentID === id) remove(info.id)
    sessions.delete(id)
    delete instructions[id]
  }
  async function answer(method: string, path: string, body: any): Promise<any> {
    const url = new URL(path, "http://host")
    const route = url.pathname.replace("/api/", "")
    if (route.startsWith("rpc/")) return reply({ output: await rpc[route.split("/")[2]!]!(JSON.parse(JSON.stringify(body.input))) })
    if (route === "info") return reply({ version: "2.7.0" })
    if (route === "location") return reply({ directory: "/project", project: { id: "project" } })
    if (route === "session/active") return reply({ data: structuredClone(active) })
    if (route === "experimental/job") return reply({ data: [] })
    if (route === "experimental/push") return reply({ data: { devices: [], sessions: {} } })
    if (route === "session") return reply({
      data: [...sessions.values()].filter(({ info }) => !url.searchParams.has("parentID") || info.parentID === url.searchParams.get("parentID")).map(data => structuredClone(data.info)),
      cursor: { next: "more" },
    })
    if (route === "experimental/session/import") {
      if (!body.messages.every((m: any) => m.id && m.type)) return { ok: false, status: 400, json: { _tag: "InvalidRequestError", message: "Expected Session.Message.Info" } }
      const { id, parentID } = body.info
      if (sessions.has(id)) return { ok: false, status: 409, json: { _tag: "ConflictError", message: `Session already exists: ${id}` } }
      if (parentID && !sessions.has(parentID)) return missing(parentID)
      const { revert, ...info } = structuredClone(body.info)
      sessions.set(id, { info: { ...info, time: { ...info.time, updated: Date.now() } }, messages: structuredClone(body.messages) })
      return reply({ data: info })
    }
    const [, id = "", rest = ""] = /^(?:experimental\/)?session\/([^/]+)\/?(.*)$/.exec(route) ?? []
    const data = sessions.get(id)
    if (!data) return missing(id)
    if (method === "DELETE") { remove(id); return reply() }
    if (method === "PATCH") { Object.assign(data.info, body); return reply() }
    if (rest === "revert/stage") { data.info.revert = { messageID: body.messageID, files: [] }; return reply({ data: data.info.revert }) }
    if (method === "PUT") { (instructions[id] ??= []).push({ key: rest.split("/")[2]!, value: body.value }); return reply() }
    if (rest === "") return reply({ data: structuredClone(data.info) })
    if (rest === "export") return reply({ data: structuredClone(data) })
    if (rest === "side/metadata") return reply({ data: null })
    if (rest === "message") return reply({ data: structuredClone(data.messages), cursor: { next: "more" } })
    if (rest === "instructions/entries") return reply({ data: structuredClone(instructions[id] ?? []) })
    return reply({ data: lists[`${id}/${rest}`] ?? [] })
  }
  async function RequestAsync(method: string, path: string, body: any) {
    const call = `${method} ${path.replace("/api/", "")}`
    log.push(call)
    return await hooks.before?.(call, body) ?? await (async () => { const result = await answer(method, path, body); return await hooks.after?.(call) ?? result })()
  }
  return { sessions, instructions, lists, active, log, hooks, RequestAsync }
}
