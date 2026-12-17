import type { ModelInfo, ModelRef, OpenCodeClient, SessionInfo, SessionTransferData } from "@opencode/client"
import type { TransferApi } from "../src/opencode-adapter"
import { destination } from "./fixtures"

// Fast settling for tests that are not about warm-up.
export const FAST_TIMING = { intervalMs: 1, quietMs: 4, limitMs: 40 }

export function fakeClient() {
  const sessions = new Map<string, SessionTransferData>()
  const calls = { imports: 0, experimental: 0, prompts: 0, exports: 0, lists: [] as unknown[], registryReads: 0 }
  const controls = {
    loseResponse: false, mismatch: false, active: false, version: "2.4.1",
    // False models a client without `client.experimental.session`, such as the 2.2.0 SDK.
    experimental: true,
    beforeImport: undefined as (() => Promise<void>) | undefined,
    beforeExport: undefined as (() => Promise<void>) | undefined,
    // Runs at the start of every registry read (counting from 1), to imitate a
    // location whose registries are still filling in.
    beforeRegistry: undefined as ((read: number) => void) | undefined,
    agents: [{ id: "build", hidden: false, mode: "primary" }] as Array<{ id: string; hidden: boolean; mode: string; model?: ModelRef }>,
    models: [{ id: "echo", providerID: "fixture", enabled: true, variants: [{ id: "default" }, { id: "high" }] }] as unknown as ModelInfo[],
    // OpenCode 2.4.1 lists its plugins only once a location has finished activating.
    plugins: [{ id: "opencode.fixture" }] as Array<{ id: string }>,
    defaultModel: undefined as ModelInfo | null | undefined,
  }
  const missing = () => Object.assign(new Error("No session"), { _tag: "SessionNotFoundError" })
  const transfer: TransferApi = {
    async import(input) {
      calls.imports++
      await controls.beforeImport?.()
      const value = structuredClone({ info: input.info, messages: input.messages }) as SessionTransferData
      sessions.set(value.info.id, value)
      if (controls.loseResponse) throw new Error("Connection lost after commit")
      return value.info
    },
    async export({ sessionID }) {
      calls.exports++
      await controls.beforeExport?.()
      const value = sessions.get(sessionID)
      if (!value) throw missing()
      return structuredClone(controls.mismatch ? { ...value, messages: [] } : value)
    },
  }
  const experimental: TransferApi = {
    import: async (input, options) => { calls.experimental++; return transfer.import(input, options) },
    export: async (input, options) => { calls.experimental++; return transfer.export(input, options) },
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
      import: transfer.import,
      export: transfer.export,
      async list(input: unknown) { calls.lists.push(input); return { data: [...sessions.values()].map(s => s.info), cursor: {} } },
      async active() { return controls.active ? Object.fromEntries([...sessions.keys()].map(id => [id, { type: "running" }])) : {} },
      async prompt() { calls.prompts++ },
    },
  } as unknown as OpenCodeClient
  // Resolved on each access so a test can switch the group off after construction.
  Object.defineProperty(client, "experimental", { enumerable: true, get: () => controls.experimental ? { session: experimental } : undefined })
  return { client, sessions, calls, controls }
}
