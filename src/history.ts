import type { ImportSource, PendingImport, RecentImport } from "./types"

export const HISTORY_LIMIT = 50

export interface RecentStore {
  list(): RecentImport[]
  put(value: RecentImport): Promise<void>
  remove(operationID: string): Promise<void>
}

const newestFirst = (a: RecentImport, b: RecentImport) => b.importedAt - a.importedAt || (a.operationID < b.operationID ? -1 : a.operationID > b.operationID ? 1 : 0)

export function toRecent(pending: PendingImport, now = Date.now()): RecentImport {
  return {
    operationID: pending.operationID, sessionID: pending.sessionID, title: pending.title,
    format: pending.format, source: pending.source, count: pending.count,
    destination: pending.destination, importedAt: now,
    ...(pending.serverID !== undefined ? { serverID: pending.serverID } : {}),
    serverLabel: pending.serverLabel,
  }
}

export function recentImports(entries: Record<string, RecentImport>): RecentImport[] {
  return Object.values(entries).sort(newestFirst)
}

export function prune(entries: Record<string, RecentImport>): Record<string, RecentImport> {
  return Object.fromEntries(recentImports(entries).slice(0, HISTORY_LIMIT).map(entry => [entry.operationID, entry]))
}

export function describeSource(source: ImportSource | undefined): string {
  if (!source) return "source not recorded"
  if (source.kind === "file") return source.path
  if (source.kind === "session") return `session ${source.sessionID}`
  return "pasted transcript"
}

export function timeAgo(then: number, now = Date.now()): string {
  const elapsed = Math.max(0, now - then)
  if (elapsed < 60_000) return "just now"
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} min ago`
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)} h ago`
  return `${Math.floor(elapsed / 86_400_000)} d ago`
}
