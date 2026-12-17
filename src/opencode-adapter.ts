import type { AgentInfo, LocationPublicRef, ModelInfo, ModelRef, OpenCodeClient, SessionInfo, SessionMessageInfo, SessionTransferData } from "@opencode/client"
import type { Destination, PendingImport, PreparedImport } from "./types"
import { withAbort } from "./async"
import { errorTag, fail, isRecord } from "./errors"
import { META, canonical, fingerprint } from "./transfer"
import { parseNative } from "./formats/native"

const SUPPORTED_VERSION = /^v?(?:2\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?|0\.0\.0-[0-9A-Za-z.-]+(?:\+[0-9A-Za-z.-]+)?)$/i

// The session transfer calls the importer needs. Described structurally, rather
// than with SDK type names, so the adapter type-checks against any 2.x SDK.
export interface TransferApi {
  import(input: { info: SessionInfo; messages: SessionMessageInfo[]; location?: LocationPublicRef }, options?: { signal?: AbortSignal }): Promise<SessionInfo>
  export(input: { sessionID: string }, options?: { signal?: AbortSignal }): Promise<SessionTransferData>
}

// How long destination resolution waits for a location's registries.
export interface RegistryTiming {
  /** Pause between registry reads while a location is still activating. */
  readonly intervalMs: number
  /** Unchanged reads that count as settled, for a cold location or a server that lists no plugins. */
  readonly quietMs: number
  /** Upper bound on waiting; the last snapshot is then used as-is. */
  readonly limitMs: number
}

export const REGISTRY_TIMING: RegistryTiming = { intervalMs: 150, quietMs: 600, limitMs: 5000 }

export interface Registry {
  directory: string
  projectID: string
  agents: AgentInfo[]
  models: ModelInfo[]
  fallback: ModelRef | undefined
  plugins: number
}

function pause(ms: number, signal?: AbortSignal) {
  const timer = new Promise<void>(resolve => setTimeout(resolve, ms))
  return signal ? withAbort(timer, signal) : timer
}

// Only the fields that take part in resolution: unrelated catalog churn, such
// as a provider pruning models in the background, must not delay settling.
function resolution(registry: Registry): string {
  return canonical([
    registry.directory, registry.projectID, registry.plugins,
    registry.agents.map(agent => [agent.id, agent.mode, agent.hidden === true, agent.model ?? null]),
    registry.models.map(model => [model.providerID, model.id, model.enabled === true]),
    registry.fallback ?? null,
  ])
}

export class OpenCodeAdapter {
  serverLabel?: string
  constructor(readonly client: OpenCodeClient, readonly timing: RegistryTiming = REGISTRY_TIMING) {}

  // OpenCode 2.4.1 moved session transfer to `client.experimental.session` and
  // deprecated the `client.session.import/export` aliases ("removed in the next
  // minor"). Clients without that group, such as 2.2.0, expose only the aliases,
  // so prefer the new group.
  private resolveTransfer(): TransferApi | undefined {
    const modern = (this.client as OpenCodeClient & { experimental?: { session?: Partial<TransferApi> } }).experimental?.session
    if (typeof modern?.import === "function" && typeof modern.export === "function") return modern as TransferApi
    const legacy = (this.client as { session?: Partial<TransferApi> }).session
    if (typeof legacy?.import === "function" && typeof legacy.export === "function") return legacy as TransferApi
    return undefined
  }

  private transfer(): TransferApi {
    return this.resolveTransfer() ?? fail("version", "This OpenCode client does not expose session transfer APIs")
  }

  async checkVersion(signal?: AbortSignal) {
    const info = await this.client.server.info({ signal })
    if (!SUPPORTED_VERSION.test(info.version.trim())) {
      fail("version", `This build supports OpenCode 2.x; the connected server reports ${info.version}.`)
    }
    if (!this.resolveTransfer()) {
      fail("version", `Connected OpenCode server (${info.version}) does not expose session transfer APIs.`)
    }
    this.serverLabel = (info.urls ?? []).flatMap(url => {
      try { return [new URL(url).origin] } catch { return [] }
    }).sort().join(", ") || undefined
    return info
  }

  // OpenCode 2.4.1 activates a location asynchronously. A cold location first
  // publishes built-in defaults (stock agents, stock models, a fallback default
  // model) and only then its configured providers, agents and plugins, which
  // the plugin registry reflects last. Reading once can resolve the wrong model
  // or report a valid selection as unavailable, so keep reading until the
  // plugins appear and the resolution inputs stop changing.
  private async registry(location: LocationPublicRef, signal?: AbortSignal): Promise<Registry> {
    const options = { signal }
    const read = async (): Promise<Registry> => {
      const [resolved, agents, models, defaults, plugins] = await Promise.all([
        this.client.location.get({ location }, options),
        this.client.agent.list({ location }, options),
        this.client.model.list({ location }, options),
        this.client.model.default({ location }, options),
        this.client.plugin.list({ location }, options),
      ])
      return {
        directory: resolved.directory, projectID: resolved.project.id,
        agents: agents.data, models: models.data,
        fallback: defaults.data ? { providerID: defaults.data.providerID, id: defaults.data.id } : undefined,
        plugins: plugins.data.length,
      }
    }
    const started = Date.now()
    let current = await read()
    let stamp = resolution(current)
    let quiet = 0
    // An already-activated location needs one confirming read; a cold one keeps
    // settling for the full quiet window once its plugins appear.
    const confirmation = current.plugins > 0 ? this.timing.intervalMs : this.timing.quietMs
    while (!(current.plugins > 0 && quiet >= confirmation) && quiet < this.timing.quietMs && Date.now() - started < this.timing.limitMs) {
      await pause(this.timing.intervalMs, signal)
      const next = await read()
      const nextStamp = resolution(next)
      quiet = nextStamp === stamp ? quiet + this.timing.intervalMs : 0
      stamp = nextStamp
      current = next
    }
    return current
  }

  async destination(
    location: LocationPublicRef,
    selection: { agent?: string; model?: ModelRef; inferred?: boolean },
    signal?: AbortSignal,
  ): Promise<Destination> {
    const registry = await this.registry(location, signal)
    return OpenCodeAdapter.select(registry, selection)
  }

  static select(registry: Registry, selection: { agent?: string; model?: ModelRef; inferred?: boolean }): Destination {
    // OpenCode 2.x puts the transformed, resolved default first in this registry.
    const selectable = (agent: AgentInfo) => agent.mode !== "subagent" && !agent.hidden
    const agent = selection.agent !== undefined ? registry.agents.find(a => a.id === selection.agent && selectable(a)) : registry.agents.find(selectable)
    if (!agent) fail("agent", selection.agent !== undefined ? `Selected agent ${selection.agent} is unavailable as a primary agent` : "No primary agent is available at the destination")

    const pick = (candidate: ModelRef | undefined, strict: boolean): ModelRef | undefined => {
      if (!candidate) return undefined
      const available = registry.models.find(item => item.providerID === candidate.providerID && item.id === candidate.id && item.enabled)
      if (!available) {
        if (strict) fail("model", `Selected model ${candidate.providerID}/${candidate.id} is unavailable at the destination`)
        return undefined
      }
      if (candidate.variant !== undefined && !available.variants.some(variant => variant.id === candidate.variant)) {
        if (candidate.variant === "default" || !strict) return { providerID: candidate.providerID, id: candidate.id }
        fail("model_variant", `Variant ${candidate.variant} is unavailable for ${candidate.providerID}/${candidate.id}`)
      }
      return candidate
    }

    let model = selection.model ? pick(selection.model, !selection.inferred) : undefined
    if (!model) {
      const fallback = agent.model ?? registry.fallback
      if (!fallback) fail("model", "Select a model with /models before importing this conversation")
      model = pick(fallback, true)!
    }
    return { location: { directory: registry.directory }, projectID: registry.projectID, agent: agent.id, model }
  }

  async export(sessionID: string, signal?: AbortSignal) {
    const transfer = this.transfer()
    for (let attempt = 0; attempt < 3; attempt++) {
      signal?.throwIfAborted()
      if ((await this.client.session.active({ signal }))[sessionID]) fail("session_busy", "The source session is still running. Import it after it becomes idle.")
      const before = await this.client.session.get({ sessionID }, { signal })
      const first = parseNative(await transfer.export({ sessionID }, { signal }))
      const second = parseNative(await transfer.export({ sessionID }, { signal }))
      const after = await this.client.session.get({ sessionID }, { signal })
      if ((await this.client.session.active({ signal }))[sessionID]) fail("session_busy", "The source session started running during export. Try again when it is idle.")
      if (fingerprint(before) === fingerprint(first.info) && fingerprint(first) === fingerprint(second) && fingerprint(second.info) === fingerprint(after)) return second
    }
    fail("source_changed", "The source changed while being exported. Try again when it is idle.")
  }

  async find(pending: PendingImport, signal?: AbortSignal): Promise<SessionInfo | undefined> {
    let info: SessionInfo
    try { info = await this.client.session.get({ sessionID: pending.sessionID }, { signal }) }
    catch (error) { if (errorTag(error) === "SessionNotFoundError") return undefined; throw error }
    const meta = info.metadata?.[META]
    if (info.id !== pending.sessionID || !isRecord(meta) || meta.operationID !== pending.operationID || meta.fingerprint !== pending.fingerprint) {
      fail("conflict", `Session ${pending.sessionID} does not belong to this import`)
    }
    return info
  }

  async reconcile(pending: PendingImport, signal?: AbortSignal): Promise<SessionInfo | undefined> {
    const info = await this.find(pending, signal)
    if (!info) return
    const exported = await this.transfer().export({ sessionID: info.id }, { signal })
    if (fingerprint(exported.messages.slice(0, pending.count)) !== pending.historyFingerprint) {
      fail("readback", `Session ${info.id} exists, but its imported history differs. Inspect it using /sessions.`)
    }
    return info
  }

  async commit(prepared: PreparedImport, signal?: AbortSignal): Promise<SessionInfo> {
    let info = await this.reconcile(prepared.pending, signal)
    if (info) return info
    try {
      info = await this.transfer().import({ ...prepared.data, location: prepared.data.info.location }, { signal })
    } catch (error) {
      // An aborted request can have committed. Reconcile independently of its signal.
      try { info = await this.reconcile(prepared.pending, AbortSignal.timeout(15_000)) } catch { /* pending record remains for explicit recovery */ }
      if (!info) throw error
      return info
    }
    if (info.id !== prepared.pending.sessionID) fail("identity", "Server returned an unexpected destination session ID")
    const verified = await this.reconcile(prepared.pending, AbortSignal.timeout(15_000))
    if (!verified) fail("readback", `Imported session ${info.id} could not be read back. Use /import recover.`)
    return verified
  }
}
