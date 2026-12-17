import { expect, test } from "bun:test"
import type { PendingImport, RecentImport } from "../src/types"
import { HISTORY_LIMIT, describeSource, prune, recentImports, timeAgo, toRecent } from "../src/history"

function entry(operationID: string, importedAt: number): RecentImport {
  return { operationID, sessionID: `ses_${operationID}`, title: `Title ${operationID}`, count: 1, destination: "C:\\dest", importedAt }
}

test("recent imports sort newest first with a deterministic tie-break", () => {
  const ordered = recentImports({ old: entry("old", 1000), b: entry("b", 2000), a: entry("a", 2000) })
  expect(ordered.map(item => item.operationID)).toEqual(["a", "b", "old"])
})

test("prune keeps the newest HISTORY_LIMIT entries without mutating its input", () => {
  const entries: Record<string, RecentImport> = {}
  for (let i = 0; i < HISTORY_LIMIT + 5; i++) entries[`op-${i}`] = entry(`op-${i}`, i)
  const snapshot = structuredClone(entries)
  const pruned = prune(entries)
  expect(pruned).not.toBe(entries)
  expect(Object.keys(pruned)).toHaveLength(HISTORY_LIMIT)
  expect(entries).toEqual(snapshot)
  expect(pruned["op-54"]).toBeDefined()
  expect(pruned["op-5"]).toBeDefined()
  expect(pruned["op-4"]).toBeUndefined()
})

test("toRecent copies pending provenance and stamps importedAt", () => {
  const pending: PendingImport = {
    operationID: "op", sessionID: "ses", fingerprint: "fingerprint", historyFingerprint: "history",
    destination: "C:\\dest", title: "Title", count: 2, created: 500,
    serverLabel: "https://server.example", format: "native", source: { kind: "session", sessionID: "ses_source" },
  }
  expect(toRecent(pending, 1234)).toEqual({
    operationID: "op", sessionID: "ses", title: "Title", format: "native",
    source: { kind: "session", sessionID: "ses_source" }, count: 2,
    destination: "C:\\dest", importedAt: 1234, serverLabel: "https://server.example",
  })
})

test("describeSource names every origin", () => {
  expect(describeSource({ kind: "file", path: "C:\\a.json" })).toBe("C:\\a.json")
  expect(describeSource({ kind: "session", sessionID: "ses_1" })).toBe("session ses_1")
  expect(describeSource({ kind: "paste" })).toBe("pasted transcript")
  expect(describeSource(undefined)).toBe("source not recorded")
})

test("timeAgo floors each boundary", () => {
  const now = 10_000_000
  expect(timeAgo(now - 59_000, now)).toBe("just now")
  expect(timeAgo(now - 60_000, now)).toBe("1 min ago")
  expect(timeAgo(now - (59 * 60_000 + 59_000), now)).toBe("59 min ago")
  expect(timeAgo(now - 3_600_000, now)).toBe("1 h ago")
  expect(timeAgo(now - 23 * 3_600_000, now)).toBe("23 h ago")
  expect(timeAgo(now - 24 * 3_600_000, now)).toBe("1 d ago")
  expect(timeAgo(now - 3 * 86_400_000, now)).toBe("3 d ago")
  expect(timeAgo(now + 5_000, now)).toBe("just now")
})
