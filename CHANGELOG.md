# Release notes

## 0.6.0 — Edit saved tool results

- Insert user and assistant messages before or after a turn. Native sessions also support adding and editing saved system updates and revising synthetic messages.
- Edit native text and tool results mid-conversation in Desktop and the TUI. Preserve supported native records and later turns in a new session. Mark edited outputs and disable stale summaries.
- Find a Desktop row by number (`#10`) or tool name. Review the edit count before saving.
- Excluding a row still creates a text-only copy. Kept tool results appear as labeled assistant text.

## 0.5.0 — Relay for OpenCode

- Review Desktop imports before saving. Search, compare edits, select a range, exclude turns and rename the copy.
- Use `/import-edit` in Desktop or TUI to revise an existing session without overwriting it. Native turn edits save dialogue only.
- Read text from Oh My Pi, Codex CLI and Claude Code JSONL and extracted ChatGPT conversation exports. Pick one conversation from a ChatGPT archive.
- Retain the `opencode-import` package ID, history stores, recovery commands and OpenCode 2.6.0 Psychoscript contract.

The old Electron GUI is unsupported. The Desktop host must have Node.js 22+ on PATH for local file selection.
