import type { SessionInfo } from "@opencode/client"
import type { Destination, Document, ImportSource, PendingImport, PreparedImport } from "./types"
import { OpenCodeAdapter } from "./opencode-adapter"
import { prepareImport } from "./transfer"
import { checkSize, DEFAULT_MAX_BYTES } from "./sources"

export interface PendingStore {
  list(): PendingImport[]
  put(value: PendingImport): Promise<void>
  remove(operationID: string): Promise<void>
}

export async function clearPending(store: PendingStore, operationID: string): Promise<string | undefined> {
  try { await store.remove(operationID) }
  catch { return "The session is available, but its pending record could not be cleared. Use /import recover to reconcile it." }
}

export async function importDocument(input: {
  document: Document
  destination: Destination
  adapter: OpenCodeAdapter
  store: PendingStore
  title?: string
  fallbackTitle?: string
  source?: ImportSource
  signal?: AbortSignal
  maxBytes?: number
}): Promise<{ session: SessionInfo; prepared: PreparedImport }> {
  const prepared = prepareImport(input.document, input.destination, input)
  prepared.pending.format = input.document.format
  prepared.pending.source = input.source
  prepared.pending.serverLabel = input.adapter.serverLabel
  prepared.pending.phase = "prepared"
  checkSize(JSON.stringify(prepared.data), input.maxBytes ?? DEFAULT_MAX_BYTES)
  input.signal?.throwIfAborted()
  await input.store.put(prepared.pending)
  input.signal?.throwIfAborted()
  prepared.pending.phase = "sending"
  await input.store.put(prepared.pending)
  input.signal?.throwIfAborted()
  const session = await input.adapter.commit(prepared, input.signal)
  const note = await clearPending(input.store, prepared.pending.operationID)
  if (note) prepared.notes.push(note)
  return { session, prepared }
}
