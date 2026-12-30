import { expect, test } from "bun:test"
import { fakeClient } from "./fake-client"
import { destination, transcript } from "./fixtures"
import { prepareImport } from "../src/transfer"
import { OpenCodeAdapter } from "../src/opencode-adapter"
import { importDocument, type PendingStore } from "../src/command"
import type { PendingImport } from "../src/types"

test("a lost response after commit is reconciled; retry doesn't import twice", async () => {
  const fake = fakeClient()
  fake.controls.loseResponse = true
  const adapter = new OpenCodeAdapter(fake.client)
  const prepared = prepareImport({ format: "transcript", data: transcript }, destination)
  expect((await adapter.commit(prepared)).id).toBe(prepared.pending.sessionID)
  expect((await adapter.commit(prepared)).id).toBe(prepared.pending.sessionID)
  expect(fake.calls.imports).toBe(1)
})

test("reconciliation accepts continuation appended after the imported history", async () => {
  const fake = fakeClient()
  const adapter = new OpenCodeAdapter(fake.client)
  const prepared = prepareImport({ format: "transcript", data: transcript }, destination)
  await adapter.commit(prepared)
  fake.sessions.get(prepared.pending.sessionID)!.messages.push({ id: "msg_new", type: "user", text: "Continue", time: { created: Date.now() } })
  expect((await adapter.commit(prepared)).id).toBe(prepared.pending.sessionID)
  expect(fake.calls.imports).toBe(1)
})

test("an unrelated destination identity is a conflict, never overwritten", async () => {
  const fake = fakeClient()
  const prepared = prepareImport({ format: "transcript", data: transcript }, destination)
  fake.sessions.set(prepared.pending.sessionID, { ...prepared.data, info: { ...prepared.data.info, metadata: {} } })
  await expect(new OpenCodeAdapter(fake.client).commit(prepared)).rejects.toThrow("does not belong")
  expect(fake.calls.imports).toBe(0)
})

test("readback catches a silent partial import and retains recovery metadata", async () => {
  const fake = fakeClient()
  fake.controls.mismatch = true
  const entries: PendingImport[] = []
  const store: PendingStore = { list: () => entries, put: async p => { entries.splice(0, entries.length, structuredClone(p)) }, remove: async () => { entries.length = 0 } }
  await expect(importDocument({ document: { format: "transcript", data: transcript }, destination, adapter: new OpenCodeAdapter(fake.client), store })).rejects.toThrow("history differs")
  expect(entries).toHaveLength(1)
})

test("failure to clear bookkeeping does not misreport a committed import as failed", async () => {
  const fake = fakeClient()
  const store: PendingStore = { list: () => [], put: async () => {}, remove: async () => { throw new Error("storage offline") } }
  const result = await importDocument({ document: { format: "transcript", data: transcript }, destination, adapter: new OpenCodeAdapter(fake.client), store })
  expect(fake.sessions.has(result.session.id)).toBe(true)
  expect(result.prepared.notes.join()).toContain("pending record")
})

test("cancel before commit and schema/version failure cause no persistence", async () => {
  const fake = fakeClient()
  const store: PendingStore = { list: () => [], put: async () => {}, remove: async () => {} }
  const controller = new AbortController()
  controller.abort()
  await expect(importDocument({ document: { format: "transcript", data: transcript }, destination, adapter: new OpenCodeAdapter(fake.client), store, signal: controller.signal })).rejects.toBeDefined()
  for (const version of ["2.7.0", "v2.7.3", "2.10.0", "v2.99.0-beta.1", "0.0.0-canary.1"]) {
    fake.controls.version = version
    await expect(new OpenCodeAdapter(fake.client).checkVersion()).resolves.toMatchObject({ version })
  }
  for (const version of ["2.6.9", "2.0.32", "v2.4.1"]) {
    fake.controls.version = version
    await expect(new OpenCodeAdapter(fake.client).checkVersion()).rejects.toThrow("opencode upgrade")
  }
  for (const version of ["1.9.0", "3.0.0", "unknown"]) {
    fake.controls.version = version
    await expect(new OpenCodeAdapter(fake.client).checkVersion()).rejects.toThrow(version)
  }
  expect(fake.calls.imports).toBe(0)
})
