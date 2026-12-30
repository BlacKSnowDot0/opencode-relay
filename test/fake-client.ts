import type { ModelInfo, ModelRef, OpenCodeClient, SessionTransferData } from "@opencode/client"
import { destination } from "./fixtures"

// Fast settling for tests that are not about warm-up.
export const FAST_TIMING = { intervalMs: 1, quietMs: 4, limitMs: 40 }

export function fakeClient() {
  const sessions = new Map<string, SessionTransferData>()
  const calls = { imports: 0, removes: 0, prompts: 0, exports: 0, lists: [] as unknown[], registryReads: 0 }
  const controls = {
    strict: false, loseResponse: false, mismatch: false, active: false, version: "2.7.0",
    beforeImport: undefined as ((data: SessionTransferData) => Promise<void>) | undefined,
    rejectImport: undefined as ((data: SessionTransferData) => boolean) | undefined,
    beforeRemove: undefined as ((sessionID: string) => Promise<void>) | undefined,
    // Session state that lives outside the export, by session ID.
    inbox: {} as Record<string, unknown[]>, sides: {} as Record<string, unknown[]>, forms: {} as Record<string, unknown[]>,
    jobs: [] as Array<{ status: string }>, terminals: [] as Array<{ status: string }>, sideOf: undefined as { mainSessionID: string } | undefined,
    unexported: {} as Record<string, SessionTransferData["messages"]>,
    instructions: {} as Record<string, Array<{ key: string; value: unknown }>>, bells: {} as Record<string, unknown>,
    beforeExport: undefined as (() => Promise<void>) | undefined,
    // Runs at the start of every registry read (counting from 1), to imitate a
    // location whose registries are still filling in.
    beforeRegistry: undefined as ((read: number) => void) | undefined,
    agents: [{ id: "build", hidden: false, mode: "primary" }] as Array<{ id: string; hidden: boolean; mode: string; model?: ModelRef }>,
    models: [{ id: "echo", providerID: "fixture", enabled: true, variants: [{ id: "default" }, { id: "high" }] }] as unknown as ModelInfo[],
    // OpenCode lists its plugins only once a location has finished activating.
    plugins: [{ id: "opencode.fixture" }] as Array<{ id: string }>,
    defaultModel: undefined as ModelInfo | null | undefined,
  }
  const events: Array<{ type: "session.deleted" | "session.created"; sessionID: string }> = []
  const listeners = new Set<(event: (typeof events)[number]) => void>()
  const emit = (event: (typeof events)[number]) => { events.push(event); for (const listener of listeners) listener(event) }
  const missing = () => Object.assign(new Error("No session"), { _tag: "SessionNotFoundError" })
  const tagged = (tag: string) => Object.assign(new Error(tag), { _tag: tag })
  const find = (sessionID: string) => sessions.get(sessionID) ?? (() => { throw missing() })()
  function remove(sessionID: string) {
    find(sessionID)
    sessions.delete(sessionID)
    delete controls.instructions[sessionID]
    delete controls.bells[sessionID]
    emit({ type: "session.deleted", sessionID })
    for (const { info } of [...sessions.values()]) if (info.parentID === sessionID) remove(info.id)
  }
  // Like the 2.7.0 server: IDs must be free, a parent must exist, and a staged undo is not imported.
  const transfer = {
    async import(input: SessionTransferData) {
      if (controls.rejectImport?.(input)) throw tagged("InvalidRequestError")
      if (sessions.has(input.info.id)) throw tagged("ConflictError")
      calls.imports++
      const value = structuredClone({ info: input.info, messages: input.messages }) as SessionTransferData
      await controls.beforeImport?.(value)
      if (sessions.has(value.info.id)) throw tagged("ConflictError")
      if (controls.strict && value.info.parentID && !sessions.has(value.info.parentID)) throw missing()
      if (controls.strict) delete value.info.revert
      sessions.set(value.info.id, value)
      emit({ type: "session.created", sessionID: value.info.id })
      if (controls.loseResponse) throw new Error("Connection lost after commit")
      return value.info
    },
    async export({ sessionID }: { sessionID: string }) {
      calls.exports++
      await controls.beforeExport?.()
      const value = find(sessionID)
      return structuredClone(controls.mismatch ? { ...value, messages: [] } : value)
    },
    side: { list: async ({ sessionID }: { sessionID: string }) => controls.sides[sessionID] ?? [], metadata: async () => controls.sideOf ?? null },
    instructions: { entry: {
      list: async ({ sessionID }: { sessionID: string }) => structuredClone(controls.instructions[sessionID] ?? []),
      put: async ({ sessionID, key, value }: { sessionID: string; key: string; value: unknown }) => { find(sessionID); (controls.instructions[sessionID] ??= []).push({ key, value }) },
    } },
  }
  const registryRead = () => { calls.registryReads++; controls.beforeRegistry?.(calls.registryReads) }
  const client = {
    server: { info: async () => ({ version: controls.version, urls: ["https://server.example"] }) },
    plugin: { list: async () => ({ data: structuredClone(controls.plugins) }) },
    location: { get: async () => { registryRead(); return { directory: destination.location.directory, project: { id: destination.projectID } } } },
    agent: { list: async () => ({ data: structuredClone(controls.agents) }) },
    model: {
      default: async () => ({ data: structuredClone(controls.defaultModel === undefined ? controls.models[0] ?? null : controls.defaultModel) }),
      list: async () => ({ data: structuredClone(controls.models) }),
    },
    config: { get: async () => [] },
    session: {
      async get({ sessionID }: { sessionID: string }) { const value = sessions.get(sessionID); if (!value) throw missing(); return structuredClone(value.info) },
      async list(input: { parentID?: string }) {
        calls.lists.push(input)
        return { data: [...sessions.values()].map(s => s.info).filter(info => !input.parentID || info.parentID === input.parentID), cursor: {} }
      },
      async remove({ sessionID }: { sessionID: string }) { calls.removes++; await controls.beforeRemove?.(sessionID); remove(sessionID) },
      async update({ sessionID, title }: { sessionID: string; title: string }) { find(sessionID).info.title = title },
      revert: { async stage({ sessionID, messageID }: { sessionID: string; messageID: string }) { return find(sessionID).info.revert = { messageID, files: [] } } },
      inbox: { list: async ({ sessionID }: { sessionID: string }) => controls.inbox[sessionID] ?? [] },
      form: { list: async ({ sessionID }: { sessionID: string }) => controls.forms[sessionID] ?? [] },
      async active() { return controls.active ? Object.fromEntries([...sessions.keys()].map(id => [id, { type: "running" }])) : {} },
      async prompt() { calls.prompts++ },
    },
    message: { list: async ({ sessionID }: { sessionID: string }) => ({ data: [...find(sessionID).messages, ...controls.unexported[sessionID] ?? []], cursor: {} }) },
    permission: { list: async () => [] },
    experimental: {
      session: transfer,
      job: { list: async () => controls.jobs },
      persistentPty: { list: async () => controls.terminals },
      push: { get: async () => ({ devices: [], sessions: structuredClone(controls.bells) }), session: { set: async ({ sessionID, ...bell }: { sessionID: string }) => { controls.bells[sessionID] = bell } } },
    },
  } as unknown as OpenCodeClient
  return { client, sessions, calls, controls, events, listeners }
}
