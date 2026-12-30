# Release notes

## 0.7.0 — Edit the session itself

- `/import-edit` now saves to the session you are editing, under the same ID, instead of creating a copy. Its subagent sessions, attachments and later turns stay. Use `/import session ses_example` to edit a copy.
- Relay backs up the originals before replacing anything, puts them back if saving fails, and offers unfinished edits in `/import recover`. Backups contain the full conversation and stay on your machine.
- Relay refuses to edit a session when something could not be restored, such as queued messages, background jobs or `/btw` side threads.
- Excluding a row while editing a session removes only that row and keeps the other tool calls. Importing a native copy with exclusions still creates a text-only session.
- **Requires OpenCode 2.7.0 or a later 2.x release.** Desktop uses GUI contract 1.23. Exports from older 2.x versions still import.
- Claude Code and Codex imports leave out rewound turns, local command output and injected context. ChatGPT imports include voice transcriptions, and Oh My Pi imports find the session name.
- Fix apostrophes in unquoted paths, closed Markdown headings such as `## User ##`, line numbers in JSONL errors, and named pipes that hung an import.
- New demo and a `stuck-on-mysql.json` example to try.
- Adding a message at the end no longer disables the last summary, and the session picker no longer offers an empty last page.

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
