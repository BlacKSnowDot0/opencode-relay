import type { Plugin } from "@opencode/plugin/tui"
import { withAbort } from "./async"

export async function openImportedSession(context: Plugin.Context, sessionID: string, signal: AbortSignal, current: () => boolean, related: string[] = []) {
  const check = () => {
    signal.throwIfAborted()
    if (!current()) throw new DOMException("Plugin generation changed", "AbortError")
  }
  check()
  // session.created marks an empty message cache complete in OpenCode 2.x.
  // Import writes historical rows without replaying per-message events.
  for (const id of new Set([sessionID, ...related])) {
    context.data.session.invalidate(id)
    context.data.session.message.invalidate(id)
    context.data.session.pending.invalidate(id)
  }
  await withAbort(Promise.all([
    context.data.session.sync(sessionID),
    context.data.session.message.sync(sessionID),
    context.data.session.pending.sync(sessionID),
  ]), signal)
  check()
  if (!context.ui.tabs.enabled() || !context.ui.tabs.focus(sessionID)) context.ui.router.navigate({ type: "session", sessionID })
}

// Saving an edit removes the session and creates it again under the same ID.
// The host closes its view on `session.deleted`, so reopen it only after the
// events have arrived; reopening earlier would be undone by a late one.
export function followReplacement(context: Plugin.Context, sessionID: string) {
  const { tabs } = context.ui
  const tab = tabs.enabled() ? tabs.list().findIndex(entry => entry.sessionID === sessionID) : -1
  let created = false, changed = Date.now()
  const stops = (["session.deleted", "session.created"] as const).map(type => context.data.on(type, event => {
    changed = Date.now()
    if (event.data.sessionID === sessionID) created = type === "session.created"
  }))
  return {
    async settled(limit = 3000, quiet = 150) {
      const started = Date.now()
      while (!(created && Date.now() - changed >= quiet) && Date.now() - started < limit) await new Promise(resolve => setTimeout(resolve, 25))
    },
    restoreTab() { if (tab >= 0) tabs.move(sessionID, tab) },
    stop() { for (const stop of stops) stop() },
  }
}
