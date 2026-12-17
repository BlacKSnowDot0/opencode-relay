import { expect, test } from "bun:test"
import type { ModelInfo } from "@opencode/client"
import { FAST_TIMING, fakeClient } from "./fake-client"
import { OpenCodeAdapter } from "../src/opencode-adapter"
import { destination, nativeFixture, transcript } from "./fixtures"
import { prepareImport } from "../src/transfer"

type Fake = ReturnType<typeof fakeClient>
const adapter = (fake: Fake) => new OpenCodeAdapter(fake.client, FAST_TIMING)

// OpenCode 2.4.1 activates a location asynchronously. A cold one publishes
// built-in defaults first (stock agents, stock models, a fallback default
// model), then its configured providers, agents and plugins.
function coldLocation(fake: Fake) {
  const configured = fake.controls.models
  const stock = { id: "build", hidden: false, mode: "primary" }
  const fallback = { id: "big-pickle", providerID: "opencode", enabled: true, variants: [] } as unknown as ModelInfo
  fake.controls.beforeRegistry = read => {
    const stage = read === 1 ? "empty" : read === 2 ? "defaults" : "configured"
    fake.controls.plugins = stage === "configured" ? [{ id: "opencode.agent" }] : []
    fake.controls.agents = stage === "empty" ? [] : [stock]
    fake.controls.models = stage === "configured" ? configured : stage === "defaults" ? [fallback] : []
    fake.controls.defaultModel = stage === "configured" ? undefined : stage === "defaults" ? fallback : null
  }
}

test("implicit default respects registry ordering and excludes hidden/subagents", async () => {
  const fake = fakeClient()
  fake.controls.agents.unshift({ id: "review", hidden: false, mode: "primary" })
  expect((await adapter(fake).destination(destination.location, {})).agent).toBe("review")
  fake.controls.agents.unshift({ id: "explore", hidden: true, mode: "subagent" })
  expect((await adapter(fake).destination(destination.location, {})).agent).toBe("review")
})

test("explicit unavailable agents, models, and variants fail before persistence", async () => {
  const fake = fakeClient()
  const adapter = new OpenCodeAdapter(fake.client, FAST_TIMING)
  await expect(adapter.destination(destination.location, { agent: "gone" })).rejects.toThrow("Selected agent")
  await expect(adapter.destination(destination.location, { model: { providerID: "missing", id: "old" } })).rejects.toThrow("unavailable")
  await expect(adapter.destination(destination.location, { model: { ...destination.model, variant: "gone" } })).rejects.toThrow("Variant")
  fake.controls.models[0]!.enabled = false
  await expect(adapter.destination(destination.location, {})).rejects.toThrow("unavailable")
  expect(fake.calls.imports).toBe(0)
})

test("a warm location resolves after a single confirming read", async () => {
  const fake = fakeClient()
  const result = await adapter(fake).destination(destination.location, {})
  expect(result).toEqual({ location: destination.location, projectID: destination.projectID, agent: "build", model: { providerID: "fixture", id: "echo" } })
  expect(fake.calls.registryReads).toBe(2)
})

test("a cold location resolves against its configured registries, not the defaults published first", async () => {
  const fake = fakeClient()
  coldLocation(fake)
  const result = await adapter(fake).destination(destination.location, {})
  expect(result).toEqual({ location: destination.location, projectID: destination.projectID, agent: "build", model: { providerID: "fixture", id: "echo" } })
  expect(fake.calls.registryReads).toBeGreaterThan(3)
})

test("an explicit selection that appears during activation is not reported unavailable", async () => {
  const fake = fakeClient()
  coldLocation(fake)
  const selection = { agent: "build", model: { providerID: "fixture", id: "echo", variant: "high" } }
  expect((await adapter(fake).destination(destination.location, selection)).model).toEqual(selection.model)
  await expect(adapter(fake).destination(destination.location, { model: { providerID: "fixture", id: "echo", variant: "gone" } })).rejects.toThrow("Variant")
})

test("a server that lists no plugins settles once its registries stop changing", async () => {
  const fake = fakeClient()
  fake.controls.plugins = []
  const result = await adapter(fake).destination(destination.location, {})
  expect(result.model).toEqual({ providerID: "fixture", id: "echo" })
  expect(fake.calls.registryReads).toBeGreaterThan(2)
})

test("waiting is bounded when registries never settle", async () => {
  const fake = fakeClient()
  fake.controls.beforeRegistry = read => { fake.controls.plugins = [{ id: `opencode.changing-${read}` }] }
  const result = await adapter(fake).destination(destination.location, {})
  expect(result.model).toEqual({ providerID: "fixture", id: "echo" })
  expect(fake.calls.registryReads).toBeLessThan(500)
})

test("cancellation interrupts the wait for a cold location", async () => {
  const fake = fakeClient()
  const controller = new AbortController()
  fake.controls.beforeRegistry = read => { fake.controls.plugins = []; if (read === 2) controller.abort(new Error("stopped")) }
  await expect(adapter(fake).destination(destination.location, {}, controller.signal)).rejects.toThrow("stopped")
})

test("session transfer prefers client.experimental.session and falls back to the deprecated aliases", async () => {
  const fake = fakeClient()
  const first = prepareImport({ format: "transcript", data: transcript }, destination)
  await adapter(fake).commit(first)
  expect(fake.calls.imports).toBe(1)
  expect(fake.calls.experimental).toBeGreaterThan(0)

  // The 2.2.0 client exposes only `client.session.import/export`.
  fake.controls.experimental = false
  const second = prepareImport({ format: "transcript", data: transcript }, destination)
  const throughLegacy = fake.calls.experimental
  expect((await adapter(fake).commit(second)).id).toBe(second.pending.sessionID)
  expect(await adapter(fake).export(first.pending.sessionID)).toMatchObject({ info: { id: first.pending.sessionID } })
  expect(fake.calls.imports).toBe(2)
  expect(fake.calls.experimental).toBe(throughLegacy)
})

test("a client without any transfer API fails the version check", async () => {
  const fake = fakeClient()
  fake.controls.experimental = false
  delete (fake.client.session as Partial<typeof fake.client.session>).import
  await expect(new OpenCodeAdapter(fake.client).checkVersion()).rejects.toThrow("does not expose session transfer APIs")
})

test("moved sessions retain recovery identity", async () => {
  const fake = fakeClient()
  const prepared = prepareImport({ format: "transcript", data: transcript }, destination)
  await adapter(fake).commit(prepared)
  fake.sessions.get(prepared.pending.sessionID)!.info.location.directory = "C:\\moved"
  expect((await adapter(fake).reconcile(prepared.pending))?.location.directory).toBe("C:\\moved")
})

test("two exported snapshots detect a fast update that idle checks miss, then retry", async () => {
  const fake = fakeClient()
  const source = nativeFixture()
  fake.sessions.set(source.info.id, source)
  fake.controls.beforeExport = async () => {
    if (fake.calls.exports === 2) source.messages.push({ id: "msg_race", type: "user", text: "New turn", time: { created: 2000 } })
  }
  const data = await adapter(fake).export(source.info.id)
  expect(data.messages.at(-1)).toMatchObject({ id: "msg_race" })
  expect(fake.calls.exports).toBe(4)
})

test("an unstable export has a bounded retry budget", async () => {
  const fake = fakeClient()
  const source = nativeFixture()
  fake.sessions.set(source.info.id, source)
  fake.controls.beforeExport = async () => { source.info.title = `revision-${fake.calls.exports}` }
  await expect(adapter(fake).export(source.info.id)).rejects.toThrow("source changed")
  expect(fake.calls.exports).toBe(6)
})

test("destination normalizes default variant and falls back cleanly for unavailable inferred models", async () => {
  const fake = fakeClient()
  fake.controls.models[0]!.variants = [{ id: "low" }, { id: "high" }] as any
  const normalized = await adapter(fake).destination(destination.location, {
    model: { providerID: "fixture", id: "echo", variant: "default" },
  })
  expect(normalized.model).toEqual({ providerID: "fixture", id: "echo" })

  const fallback = await adapter(fake).destination(destination.location, {
    model: { providerID: "other", id: "missing", variant: "max" },
    inferred: true,
  })
  expect(fallback.model).toEqual({ providerID: "fixture", id: "echo" })

  const droppedVariant = await adapter(fake).destination(destination.location, {
    model: { providerID: "fixture", id: "echo", variant: "unavailable" },
    inferred: true,
  })
  expect(droppedVariant.model).toEqual({ providerID: "fixture", id: "echo" })
})
