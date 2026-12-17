import type { Plugin } from "@opencode/plugin/tui"
import { withAbort } from "./async"

export async function openImportedSession(context: Plugin.Context, sessionID: string, signal: AbortSignal, current: () => boolean) {
  const check = () => {
    signal.throwIfAborted()
    if (!current()) throw new DOMException("Plugin generation changed", "AbortError")
  }
  check()
  // session.created marks an empty message cache complete in OpenCode 2.x.
  // Import writes historical rows without replaying per-message events.
  context.data.session.invalidate(sessionID)
  context.data.session.message.invalidate(sessionID)
  context.data.session.pending.invalidate(sessionID)
  await withAbort(Promise.all([
    context.data.session.sync(sessionID),
    context.data.session.message.sync(sessionID),
    context.data.session.pending.sync(sessionID),
  ]), signal)
  check()
  if (!context.ui.tabs.enabled() || !context.ui.tabs.focus(sessionID)) context.ui.router.navigate({ type: "session", sessionID })
}
