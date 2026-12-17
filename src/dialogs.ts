import type { Dialog } from "@opencode/plugin/tui/context"

// Own only this operation's dialog. Network cancellation must not clear an
// unrelated modal, and unresolved host promises must not keep old work alive.
export class OwnedDialogs {
  private active?: { close: () => void }
  constructor(private readonly dialog: Dialog, private readonly current: () => boolean) {}

  run<T>(show: () => Promise<T>, signal: AbortSignal): Promise<T | undefined> {
    signal.throwIfAborted()
    if (!this.current()) return Promise.resolve(undefined)
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (value?: T, error?: unknown) => {
        if (settled) return
        settled = true
        signal.removeEventListener("abort", close)
        if (this.active === owned) this.active = undefined
        if (error !== undefined) reject(error)
        else resolve(value)
      }
      const close = () => {
        try { if (this.active === owned && this.current()) this.dialog.clear() } catch { /* host already disposed */ }
        finish()
      }
      const owned = { close }
      this.active = owned
      signal.addEventListener("abort", close, { once: true })
      try { void show().then(value => finish(value), error => finish(undefined, error)) }
      catch (error) { finish(undefined, error) }
    })
  }

  close() { this.active?.close() }
}
