# Relay user guide

Bring a conversation into OpenCode, or edit a session you already have, and continue from there. Works in Desktop and the terminal. The package and plugin ID are `opencode-import`.

**Try it:** Run `/import` and open [the example conversation](../examples/conversation.md). On Desktop, pick a turn from the left, revise the text, then choose **Save edited copy**. The file stays unchanged. To change an existing conversation, run `/import-edit` in an idle session and choose **Save changes**. This updates that session and does not create a copy.

## What can I import?

| Source | Input | What Relay keeps |
| --- | --- | --- |
| OpenCode | Native export or idle session | Native history with [compatibility adjustments](compatibility.md) |
| Markdown | `## User` and `## Assistant` headings | Conversation text and optional title |
| Portable transcript | `opencode-transcript` v1 JSON | Roles, text, title and optional timestamps |
| Oh My Pi | Session JSONL | Title, and user and assistant text on the last recorded branch; linear history for unlinked logs |
| Claude Code | Session JSONL | Main conversation text on the newest branch, so rewound turns stay out; excludes sidechains, meta messages and local command output |
| Codex CLI | Rollout JSONL | User and assistant text in `response_item` messages, without rolled-back turns and context that Codex added itself |
| ChatGPT | Extracted `conversations.json` or one conversation object | Text along the selected conversation's active branch |

External adapters are experimental. They import text only. Tool actions, reasoning blocks, files, system messages and original usage are omitted. Unzip archives first. For ChatGPT, select one conversation per import. The default size limit is 10 MiB **for the entire input**, including any unselected conversations. Use a smaller export if needed.

## Review and edit

- **Desktop:** `/import` opens the Import Center. Review the destination and text before saving. Search, jump between turns, compare the original and draft, undo or redo typing in the current field, and exclude or restore turns. Use **Keep from here**, then **Keep through here** to narrow a range. **Include all** resets selection.
- **TUI:** `/import-edit` edits the active session or prompts for a source from Home. `/import-edit session ses_example` edits another session in place. `/import-edit paste` and `/import-edit ./chat.md` review a transcript and import it as a new session. Choose a turn to edit, exclude or restore it. `/import` retains quick import for native sessions, portable JSON and Markdown. External formats always open review.
- **Native sessions:** Edit user text, assistant text, saved tool text, tool errors and finished shell output. Desktop search accepts a tool name or a row number like `#10`. Multiple text blocks can share a message. Tool edits carry a visible label. Commands, inputs and files stay unchanged. Later replies stay as written, so check them for outdated assumptions. Relay disables later completed summaries that could hide your correction. This can increase context size.
- **Inserting messages:** Select a row and choose **Add before** or **Add after**, then choose a role and type the message. In the TUI you can also choose **Add message at end**. Insertions go around the entire native message, keeping related tool calls and their results together. Use **Remove** to discard a new row.
- **System updates:** Native OpenCode sessions support inserting and editing saved system updates and editing synthetic messages. Search for `system update` or `synthetic` in Desktop. Live server instructions, configuration, and updates generated after saving are not part of it. Portable and external transcripts support user and assistant insertions only.
- **Exclusions when editing a session:** Only the excluded rows are removed. Everything else keeps its tool calls, attachments and IDs. Files changed by a removed reply keep those changes.
- **Exclusions when importing:** Excluding an original row of a native session creates a **text-only copy**. Kept tool results and system or synthetic updates become labeled assistant text. Attachments, structured calls and hidden records are omitted. Without exclusions, the copy can include native records outside the preview.
- **Trust:** Use trusted sources. Imported content can affect future model responses. Relay makes no model requests during import, and it does not execute historical tool calls. When copying to another server, the destination receives the imported data. Repeat reads the original source again; edits are not stored in import history.

## Edit a session in place

`/import-edit`, or **Edit current session** in the Desktop Import Center, saves to the session you are editing. Its ID, tab position, subagent sessions, creation time, saved instructions and staged undo stay the same, and nothing is added to the recent imports. To keep the original and change a copy, use **Browse sessions** in Desktop or `/import session ses_example`.

OpenCode has no way to change a stored message. Relay therefore writes a backup, deletes the session together with its subagent sessions, and imports them again under the same IDs. The session closes and reopens for a moment, and OpenCode may show a notice that it was deleted. “Last updated” becomes the time you saved. In the TUI, a pinned session loses its pin. Edited replies lose their saved reasoning. Changing only the title skips all of this.

- Nothing is deleted until the backup has been written and read back, and the session is confirmed idle and unchanged since you opened it. Otherwise Relay stops and tells you why.
- If saving fails partway, Relay puts the original back. After deletion starts, `/import-cancel` no longer stops the save: it finishes or is undone.
- If the original cannot be put back, for example because the connection is gone, the message shows the path of the backup. `/import recover` restores the session from it. Relay does not edit that session again until this is resolved.
- Backups are on the machine that runs Relay, in `~/.local/share/opencode-relay/backups` (or under `XDG_DATA_HOME`). They contain the full conversation. Relay keeps the five newest finished ones for up to 30 days, and unfinished ones until you recover or dismiss them.

Relay refuses to edit in place when deletion would lose something it cannot restore: a session or subagent that is running or waiting for an answer, queued messages, background jobs, an open terminal, `/btw` side threads, an undo that also changed files, or a reply that never finished. Import a copy instead, or resolve it first.

[Release notes](../CHANGELOG.md) · [Roadmap](../ROADMAP.md) · [Authoring guide](session-authoring.md)

**Requires OpenCode 2.7.0 or a later 2.x release.** Desktop uses experimental Psychoscript GUI contract 1.23. Earlier Electron builds cannot load this GUI. Replace any previous `opencode-import` entry in your configuration; loading both copies can cause conflicting commands and RPC handlers.

## Install from GitHub

```sh
opencode plugin add github:BlacKSnowDot0/opencode-relay#v0.7.0
```

This installs a [release](https://github.com/BlacKSnowDot0/opencode-relay/releases) globally and stays on it. Use `#main` instead of the version to follow every update. Use `opencode plugin list` to check the installation.

To switch versions, remove the installed one first. Adding another version does not replace it, and two copies conflict. For example, to move from `main` to a release:

```sh
opencode plugin remove github:BlacKSnowDot0/opencode-relay#main
opencode plugin add github:BlacKSnowDot0/opencode-relay#v0.7.0
```

## Install from this checkout

Requires Node.js 22+ and Bun for development/builds. Desktop file imports also require `node` on the Desktop process's PATH.

```sh
npm ci
bun run compile
```

### OpenCode Desktop (and TUI)

Add the checkout's absolute path to `plugins` in your global `~/.config/opencode/opencode.json` (or `.jsonc`). On Windows this is normally `%USERPROFILE%\.config\opencode\opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["C:/path/to/opencode-relay"]
}
```

Merge this entry with your existing plugins/settings. One entry in global `opencode.json(c)` loads the `./server`, `./gui-experimental` (OpenCode Desktop), and `./tui` parts together. Enable the GUI when prompted in Desktop (**Settings > Extensions > Plugins**). It requests `server-write` for local validation RPC and session imports, and `process` to read a user-selected file with Node.js even outside the active workspace. Desktop can ask for approval again after files change.

### TUI-only (or remote-server TUI)

If you only use the terminal UI or connect the TUI to a remote server that does not have the plugin installed, add the path to `plugins` in your global `~/.config/opencode/cli.json` instead:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": ["C:/path/to/opencode-relay"]
}
```

Reopen the TUI after the initial `cli.json` installation.

For distribution, run `npm pack` and install the resulting tarball into a local package directory. Point `opencode.json(c)` (or `cli.json`) at that installed `node_modules/opencode-import` directory. The package also includes the `opencode-import` validator executable. `@opencode/plugin` and `@opencode/client` are optional peer dependencies: the OpenCode server, TUI, and Desktop hosts supply them at runtime, so installing this package brings only its three runtime dependencies. Install those two packages yourself only when compiling against the package's TypeScript types.

## Import

```text
/import
/import-edit
/import-edit session ses_example
/import ./rollout.jsonl
/import ./conversation.transcript.json
/import "C:\My Files\session.json"
/import ./conversation.md --title "Debugging handoff"
/import session ses_example
/import paste
/import history
/import recover
/import-cancel
```

In **OpenCode Desktop**, you can also trigger imports from:

- **File > Import Conversation…** in the app menu
- **Import conversation…** in the session's project/location menu
- The **Command Palette** (`Import conversation`, `Import conversation from file`, `Import conversation from paste`, `Import a copy of a session`, `Import conversation to server…`, `Relay: Edit session`, `Recent imports`, `Recover interrupted import`, `Cancel import or edit`)

**Importing to a remote server from OpenCode Desktop:** You do **not** need to install `opencode-import` on the remote server to import into it from OpenCode Desktop. OpenCode Desktop runs the plugin locally (from your local `opencode.json`), reads files on your Desktop machine, and writes directly to the remote OpenCode server's built-in session transfer API. Either run `/import` from inside a session on the remote server, choose the remote server when prompted on Home, or run **Import conversation to server…** from the Command Palette. You can also copy an existing session across servers via **Switch source server…** in the session picker.

Behavior:

- `/import` opens a file/paste/existing-session selector. On OpenCode Desktop it also offers the native OS file picker. Once anything has been imported, it offers recent imports.
- Files are read on the **client machine** (the Desktop app or TUI machine), even when targeting a remote server. TUI paths are relative to its launch directory. Desktop paths are relative to the local destination workspace, or to your local home for remote destinations. `~` uses the local home directory.
- The destination is the active session's project/location. On the home screen, the TUI uses its current/default location and OpenCode Desktop uses your project (or asks you to choose a project/folder when multiple are listed).
- Each explicit import creates a fresh root session with individual historical turns. Sending your next prompt continues that conversation.
- The selected destination model and current session agent are used for continuation. From the home screen, the plugin uses configured defaults.
- OpenCode fills a project's agent, model and plugin registries asynchronously after it opens. `/import` waits for them, so importing into a freshly opened project resolves the configured default model rather than a built-in fallback.
- Importing creates history without making a model request or running historical tools.
- `session <id>` copies an idle session from the connected server. The picker supports pagination.
- Paste accepts multiline JSON, JSONL or structured Markdown. Desktop opens a multiline paste dialog with an optional session title. The TUI prompt retains the full pasted text.
- `/import history` lists the 50 most recent imports, newest first. In Desktop, select an entry and choose **Open**, **Import again** (file/session only), or **Remove from history**. In the TUI, press **Enter** to open, **Ctrl+R** to repeat a file or session import as a new copy, and **Ctrl+D** to remove the entry without deleting the session. History keeps titles, source paths or session IDs, destinations, and times, never transcript text, so a pasted import cannot be repeated. It survives restarts. The new Desktop stores start fresh; the plugin does not migrate the old Electron history or pending records.
- `/import recover` reconciles an interrupted request using its saved destination identity and history fingerprint. Records show their server and phase; forget a stale record (without deleting session data) using the **Forget** button in Desktop or **Ctrl+D** in the TUI.
  It also lists edits that did not finish. Recovering one brings back every session that is missing and leaves existing ones alone. If the session exists, Desktop can also restore the original version.
- `/import-cancel` cancels a pending import or edit. Desktop checks for cancellation between requests. Once the write starts, Desktop waits for reconciliation and offers to open the session if it was saved.

For filenames starting with `--`, use `/import -- --filename.json`. For a file named `paste`, `history`, `recover`, or `session`, use its explicit path such as `./paste`.

## Agent-authored sessions

An agent can write this file directly; the importer supplies OpenCode's internal IDs, usage placeholders, and session metadata:

```json
{
  "format": "opencode-transcript",
  "version": 1,
  "title": "Task handoff",
  "messages": [
    { "role": "user", "content": "Implement cache invalidation." },
    { "role": "assistant", "content": "Handoff summary: implementation is pending. Next: inspect the update handler and add a regression test." }
  ]
}
```

See [the authoring guide](session-authoring.md), [JSON Schema](../schemas/transcript-v1.schema.json), and [examples](../examples/).

Validate locally:

```sh
node dist/validate-cli.js validate examples/agent-handoff.transcript.json --json
```

After installing the package executable:

```sh
opencode-import validate handoff.transcript.json --json
```

Exit codes: **0** valid, **1** invalid format/schema, **2** invocation/file-read failure. Validation works offline for portable JSON, structured Markdown, and the bundled native OpenCode 2.x schema (`schemas/native-v2.schema.json`, generated from OpenCode 2.7.0). Import also checks the live destination.

## Markdown

```markdown
# Conversation title

## User
The task or question.

## Assistant
Context and the previous answer.
```

Role headings must be top-level `## User` or `## Assistant` headings (case-insensitive). Code blocks, blockquotes, indented code, and escaped headings remain message content. Use `\## User` for a literal role-like heading in a message. An optional `# Title` may precede the first turn; other preamble text is rejected.

The parser removes the role heading and its immediate line ending, preserving the body exactly—including blank separators and CRLF. JSON offers exact control over leading/trailing message whitespace.

## Native OpenCode sessions

```sh
opencode session export ses_example > session.json
```

Import either the raw `{ "info": ..., "messages": [...] }` document or its HTTP `{ "data": ... }` envelope. Supported native message types include user, assistant, system, synthetic, skill, shell, compaction, selection/location records, and idle markers.

The importer copies projected history and assigns new session/message IDs. Source parent relationships, permissions, revert state, and session settings are archived in provenance. Historical agent/model information remains in the messages; continuation uses the destination selection.

Concrete normalization details appear after import:

- Assistant turns and model-switched records are relabeled with the selected destination model (`providerID`/`id`/`variant`); original models are archived in provenance metadata.
- Message timestamps are rebased so the newest message lands at import time, preserving relative gaps; the applied shift is recorded as `timeShift` in session metadata. An assistant message's `firstToken` stamp (recorded by OpenCode 2.4.1) is shifted with it.
- Unfinished assistant/tool/shell/compaction records are made terminal so OpenCode retains them as history.
- Provider continuation state and filesystem snapshots are archived in metadata.
- Completed textual compactions retain their summary and recent-context text. Provider-native checkpoints (which carry no usable text) are made non-bounding, so earlier history stays in context instead of being silently hidden.
- Provider-hosted tools (for example `web_search_preview`) are converted to readable historical text, so the session can continue on a different provider; the original payload is archived.
- A staged undo/revert is honored: the undone boundary and later turns are archived in session metadata, not restored to active context.
- A final location transition records the destination directory, so the next request is not told the session still lives at the source location.
- The imported chat is populated before it opens; you should see the messages immediately, without closing and reopening the session.
- Embedded attachments and data-URI tool files are retained. External tool-file links become visible text links; the export does not embed their contents.
- Sanitized exports retain their existing redactions.

Copied historical cost/token counters are preserved. Authored transcripts use required zero counters marked as unknown usage. See [compatibility details](compatibility.md).

## Options

In `opencode.json(c)` (applies to OpenCode Desktop and server-loaded TUI) or `cli.json` (TUI-only):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "C:/path/to/opencode-relay",
      "options": {
        "maxBytes": 10485760,
        "defaultAgent": "build"
      }
    }
  ]
}
```

`maxBytes` limits both input and the prepared transfer payload (default 10 MiB). Native provenance can make the prepared payload larger than its input. `defaultAgent` selects the home-screen fallback; an active session's agent takes precedence. The server may enforce its own smaller request limit.

## Development

```sh
bun run typecheck
bun run test
bun run compile
bun run test:integration
bun run test:tui
bun run test:desktop
```

Unit tests cover formats, authoring, native normalization, path parsing, import history, failure recovery, and UI behavior. Integration tests run the GUI source with simulated Desktop services against isolated OpenCode servers with a local recording provider and disposable databases. The TUI smoke test drives the real terminal through a pseudoterminal and writes its transcript under `.test-artifacts/`. The Desktop smoke test checks registration in the real headless app; set `OPENCODE_DESKTOP` to the executable path if needed.

`integration/probe.ts` reproduces the compatibility spike and regenerates `schemas/native-v2.schema.json` from an isolated OpenCode 2.x server. Build output in `dist/` is committed, because installing from GitHub uses it. Run `bun run compile` after changing `src/`; the integration tests load the plugin from there too.
