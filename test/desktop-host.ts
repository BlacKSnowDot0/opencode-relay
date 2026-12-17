import { readFileSync } from "node:fs"
import { join } from "node:path"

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
export function desktop(directory: string, services: Record<string, any> = {}) {
  const commands: Record<string, any> = {}, dialogs: Record<string, any> = {}, menu: Record<string, any> = {}
  const stores: Record<string, any> = {}, signals: Record<string, ReturnType<typeof signal>> = {}
  const errors: string[] = [], opened: any[] = [], editors: any[] = [], choices: string[] = []
  function store(name: string, initial: any) {
    if (!(name in stores)) stores[name] = initial
    const Changed = signals[name] ??= signal()
    return { Changed, Get: () => structuredClone(stores[name]), Set: (v: any) => { stores[name] = structuredClone(v); return Changed.Fire(v) } }
  }
  const host = {
    Store: { Value: store, Memory: store },
    System: { RandomId: () => crypto.randomUUID(), Now: Date.now },
    Sessions: { Routed: () => null, Get: () => null, RoutedChanged: signal() },
    Servers: { Current: () => "local", List: () => [{ key: "local", name: "Local", isLocal: true }] },
    Models: { Changed: signal() },
    Composer: { Active: () => false, Model: () => null },
    Tabs: { Open: (spec: any) => opened.push(spec) },
    Toast: { Info() {}, Success() {}, Show: () => ({ Dismiss() {} }), Error: (...args: string[]) => errors.push(args.join(": ")) },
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
    new Function("module", "require", "task", source)(mod, load, { delay() {}, wait: (s: number) => Bun.sleep(s * 1000) })
    return mod.exports
  }
  load("./app")
  load("./init")
  return { commands, dialogs, menu, stores, errors, opened, editors, choices, host, load, ctx }
}
