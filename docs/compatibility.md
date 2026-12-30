# Compatibility and transfer semantics

## Target

The plugin requires **OpenCode 2.7.0 or later** within 2.x, and also accepts `0.0.0-*` dev builds. Older servers are refused with a message that asks to run `opencode upgrade`. The Desktop API is experimental and the GUI targets contract 1.23. Portable schema version `1` is a separate, stable authoring contract.

For native `{ info, messages }` documents, `schemas/native-v2.schema.json` (generated from the 2.7.0 server) enforces the root `{ info, messages }` envelope, message discriminants, and required fields/types while tolerating additive nested fields introduced in newer `2.x` releases. Session **files** exported by earlier 2.x releases still import. During transfer normalization, `native` records and `2.0.x` fields (`providerState`, `providerResultState`, `providerContext`, `compaction.recent`, `reasoning.state`) are archived in provenance and stripped from active messages, as is the `credentialID` that 2.7.0 adds to assistant and compaction records. Compared with 2.4.1, the 2.7.0 schema only adds optional fields (`credentialID`, and `data` on running tools); no message variant was added or removed.

Native endpoints:

- `POST /api/experimental/session/import`
- `GET /api/experimental/session/{sessionID}/export`

The Promise client exposes them as `client.experimental.session.import(...)` and `client.experimental.session.export(...)`. Both return unwrapped session/transfer values. Registry methods such as `agent.list` and `model.default` return location-scoped envelopes with `data`.

## Verified behavior

The real-server integration test establishes:

- Import preserves supplied session/message IDs. Existing session IDs conflict; message IDs are globally unique. The plugin allocates new IDs.
- Allocated IDs use OpenCode's native ascending format (`<prefix>_` + time-ordered hex + random suffix). This is load-bearing: the TUI keeps rows with `message.id < revertBoundary` and the client cache drops rows at/after a committed boundary, so non-sortable IDs make `/undo` hide (and on commit, locally discard) the imported history. Sortable IDs keep `/undo` scoped to the last turn.
- The imported session is idle. A transcript ending with a user turn does not itself schedule generation.
- A subsequent request contains imported user/assistant history.
- Imported session information can normalize an omitted model variant to `default`.
- Source parent relationships can point at absent sessions. The plugin creates root copies and archives source info.
- Source location/agent/model selection records remain historical. Destination session info supplies the live location and selection.
- A message-ID collision rolls the import back; the destination session is absent afterward.
- History survives a server restart and can be copied across projects.
- A freshly started server resolves the configured default model for its first import, although its registries are still filling in (see [Destination resolution](#destination-resolution)).
- An assistant message's `time.firstToken` stamp is rebased together with the rest of its message.
- Local directory loading uses the package's `./tui` export. The package also ships a root `tui.js` bridge.

## Destination resolution

OpenCode activates a location asynchronously. Immediately after a server or project starts, registry reads pass through three states: empty; built-in defaults (stock agents, stock models, and the fallback `opencode/big-pickle` default model); then the configured providers, agents and plugins. The middle state looks valid, so a single read resolved the fallback model, and a continuation prompt went to that provider instead of the configured one.

`OpenCodeAdapter.destination` therefore reads the location, agent, model, default-model and plugin registries together until the plugin registry is non-empty (the last to fill) and the inputs to resolution are unchanged on a confirming read. An already active location needs one confirming read (150 ms). A cold location, or a server that lists no plugins, waits for 600 ms of unchanged reads. Waiting is capped at 5 s and then proceeds with the last snapshot, so a genuinely invalid selection still produces its normal error instead of a hang. `/import-cancel` interrupts the wait.

## Editing in place

`/import-edit` in an open session, on a session picked from the list, or with `session <id>` changes that session and keeps its ID. Files, pasted text, `/import session <id>` and transfers between servers still create new sessions.

OpenCode has no endpoint that changes a message, and an import over an existing ID answers `ConflictError`. A save therefore removes the session, which also removes its subagent sessions, and imports all of them again under their own IDs. `src/replace.ts` computes the edited history and `src/in-place.ts` performs the save:

1. The session must be idle and still match what was opened for editing. Every session below it is exported too.
2. The save is refused, with nothing changed, when it would lose something (see below).
3. The originals are written to a backup and read back.
4. Each import is sent once while the sessions still exist. OpenCode validates the whole request before it answers `ConflictError`, so a rejected history or a proxy's size limit is found before anything is removed.
5. Everything is compared with the backup once more, then removed, imported (parents first) and verified by export.

A save that only changes the title uses the normal update endpoint. Cancelling works until step 5. After that the save finishes or is rolled back. If a step fails, Relay looks at what the server holds and restores the originals. It never removes a session whose history it did not write. If the restore fails as well, the message names the backup file.

### What an edit changes

Messages that are not edited keep their IDs, times, model, tool calls and provider state. Inserted messages get IDs that sort between their neighbours, which `/undo` depends on.

- An edited or removed reply loses its saved reasoning and provider state, because those describe the original text. Provider-hosted tool calls in it become text.
- Edited tool output is labeled as edited. The call and the saved reasoning stay.
- Summaries created after the first change are disabled, so the corrected history is used instead.
- Turns hidden by a staged `/undo` are left alone and stay hidden.

### What is refused

A save stops before removing anything if the session or one of its subagent sessions has `/btw` side threads, queued messages, open permission requests or questions, background jobs, a running terminal, an undo that also changed files, or a reply or command that never finished (OpenCode leaves those out of exports). It also stops if the session is itself a `/btw` thread, if its parent is gone, if its directory belongs to another project now, or if an earlier edit of it is unfinished.

### What is not preserved

- The "last updated" time becomes the time of the save, for the subagent sessions as well.
- Variables of Code Mode, the working directory of the experimental persistent shell, the server's internal event log and the prompt cache are lost. OpenCode offers no way to read them, so Relay cannot warn about them.
- In open clients the session closes for a moment, and OpenCode shows its own "was deleted" notice. Relay reopens it, at its old tab position. A pinned session is unpinned, and the draft model and agent selection for it is cleared.

A staged undo, saved instruction entries and phone notification settings are not part of an import. Relay puts them back separately.

### Backups

Backups are stored in `$XDG_DATA_HOME/opencode-relay/backups`, or `~/.local/share/opencode-relay/backups`. **They contain the full text of the original session and its subagent sessions.** The directory has mode 0700 and the files 0600. In the TUI they are on the machine that runs the TUI. In Desktop they are on the machine of the local server.

A backup is unfinished until its session is verified. The five newest finished backups are kept, for at most 30 days, and older ones are deleted when a later save finishes. Unfinished backups are never deleted. After a crash the TUI points to `/import recover`, which restores the sessions that are missing and leaves existing ones as they are. **Ctrl+D** there marks a backup as finished without restoring it.

## Native records

These rules apply to imports, which create a new session.

| Record | Import treatment |
| --- | --- |
| User | Exact text and embedded attachment data retained |
| Assistant text/reasoning | Text retained, provider-specific continuation state archived; `model` replaced with the destination's selected model (original archived) |
| Model-switched record | `model` replaced with the destination's selected model (original archived) |
| Message timestamps | Rebased so the newest message is at import time, preserving relative gaps, including `firstToken`; shift recorded as `timeShift` in session metadata (recover originals by subtracting it) |
| Completed/error tool | Inputs, IDs, and text results retained as history |
| Running/streaming tool | Converted to a terminal interrupted error; original state archived |
| Unfinished assistant | Current content retained and completion timestamp supplied |
| Completed textual compaction | Summary/recent text retained; provider state archived |
| Provider-native/empty completed compaction | Converted to a non-bounding terminal record; original checkpoint archived, so earlier history remains in context |
| Running compaction | Terminal interrupted failure, original partial record archived |
| Provider-hosted tool (`executed: true`) | Converted to provider-neutral historical text (name, ID, input, result); original payload archived |
| Staged revert in source | Boundary and later turns excluded from active history and archived under session metadata |
| Shell | Historical command/output retained; running state becomes killed |
| System/synthetic/skill | Message text retained |
| Agent/model/location selection | Retained as historical records |
| Idle | Retained |
| External tool-file URI | Visible text link plus original metadata |
| Embedded tool-file data URI | Retained |
| Filesystem snapshot | Archived; source snapshot storage is not transferred |

OpenCode's native export omits unsettled records. The session-ID workflow therefore requires an idle source. Files containing unfinished records are explicitly normalized before import, because the native importer also filters unsettled records.

The source session's permissions, parent/fork/revert settings, timestamps, and metadata are retained under the destination's `metadata["opencode-import"].source`. The new session uses the selected destination state. Imported message metadata records original message IDs and any normalization data.

## Immediate display

In OpenCode 2.x the TUI marks a newly created session's (empty) message cache as loaded when it processes `session.created`. Native import inserts historical rows without replaying per-message events, so navigating straight to the session could show an empty chat until the session was closed and reopened. The plugin therefore invalidates the session/message/pending caches, awaits `data.session.sync`, `data.session.message.sync`, and `data.session.pending.sync`, and only then focuses or navigates to the session. The same sequence runs for recovered sessions.

## Recovery

The plugin persists operation ID, destination session ID/location, source fingerprint, expected-history fingerprint, title, message count, server label, and phase (`prepared`/`sending`) before sending the import, and since 0.4.0 the source origin (resolved file path or source session ID). Transcript bodies are not written to plugin storage. Recovery identifies a session by its immutable operation provenance and history — not by its current directory — so moving an imported session does not break reconciliation. The recovery picker can forget a stale record with **Ctrl+D** without deleting any session.

After a lost response, it looks up that destination and verifies operation provenance. It then exports the imported history and checks its fingerprint. Recovery compares the imported prefix, allowing later conversation turns to have been appended. Repeating a prepared operation reuses its identity; a new explicit import creates a separate copy.

`/import recover` can open a completed import after a TUI restart. Records whose destination is absent remain available so they can be reconciled against the original server. A history mismatch is reported for inspection rather than treated as successful recovery.

## Import history

Each completed import is recorded in the plugin's durable storage under `history-v1`, keyed by its operation ID, newest first and capped at 50 entries. An entry holds the session title, source origin (resolved file path, source session ID, or `paste`), destination session ID and directory, message count, import time, and server label. Transcript text is never written: pasted content is deliberately not retained, so a pasted import cannot be repeated. An import that turns out to have completed is added when it is recovered, because pending records carry the same source origin. Recording is best-effort: a storage failure adds a note to the import report and never fails the import.

`/import history` opens the picker, which is also offered in the `/import` menu once an import exists. Enter focuses the imported session after confirming that it still exists on the connected server; otherwise it reports that the session was deleted or imported through another server. **Ctrl+R** runs the recorded file or session through the normal import path as a new copy, and **Ctrl+D** removes only the history entry. These follow the host's own dialog conventions (`dialog.*.rename`/`refresh` use Ctrl+R, `dialog.*.delete` use Ctrl+D).

## OpenCode Desktop (`./gui-experimental`)

The package exports three OpenCode plugin parts alongside its library entrypoint (`.`):

- `./server` (`dist/server.js`): registers the `opencode-import` RPC methods. `args`, `digest`, `inspect`, `prepare` and `replace` parse, validate and transform what they are given, without opening a file or making a request. `backup-write`, `backup-list`, `backup-read` and `backup-done` only touch Relay's backup directory and take generated IDs, never paths.
- `./tui` (`dist/tui.js`): terminal UI plugin (`@opencode/plugin/tui`).
- `./gui-experimental` (`gui/plugin.toml`): [Psychoscript source](https://opencode.ai/docs/build/plugins/gui) for the [2.7.0 contract](https://github.com/anomalyco/opencode/blob/v2.7.0/packages/desktop/crates/opencode-plugin-spec/docs/api.md). `build:gui` checks the JavaScript against the published host declarations.

`gui/app.js` contributes the File menu item. A shared memory value signals the focused window. `gui/init.js` contributes commands, the location menu slot, a multiline editor and native selection dialogs. Desktop's stores hold pending records, recent imports and model preferences. No automatic import of the legacy Electron stores is attempted.

`gui/transfer.js` uses `Server.RequestAsync` with explicit server keys and the 2.7.0 HTTP response envelopes. The local server handles validation, including for remote imports, so it receives the selected source text or session export. The remote server only needs the built-in experimental transfer API. `server-write` permits the RPC and import requests. `process` permits a fixed Node.js file reader because `Workspace.ReadFileAsync` is limited to the active local workspace. The path and byte limit travel on stdin. File import requires Node.js 22+ on PATH. Pending metadata is stored before the write and removed after verified readback. Cancellation during a write allows the write and verification to finish.

## Packaging

`@opencode/plugin` and `@opencode/client` are optional peers (`>=2.7.0 <3.0.0`) pinned to 2.7.0 for development. The server and TUI supply the runtime plugin SDK, and Desktop supplies `@opencode/plugin` and `@opencode/ui` in the GUI runtime. Code that compiles against the package's published types needs both SDK packages installed by the consumer.

## Verification commands

```sh
bun run typecheck
bun run test
bun run compile
bun run test:integration
bun run test:tui
bun run test:desktop
```

The integration provider is a local HTTP recording fixture. It supplies deterministic responses and does not use paid model credentials. Each run uses its own database, configuration, and project directories under the OpenCode temporary directory. Prompts are sent only after an import is confirmed to use the fixture model. On Windows the test server still watches the real `~/.opencode` and `~/.agents/skills` directories, which it resolves independently of `HOME`, `USERPROFILE`, `HOMEDRIVE` and `HOMEPATH`, so keep test-sensitive content out of them.

Integration and TUI tests prefer the installed CLI over ancestor `node_modules/.bin` shims. Set `OPENCODE_IMPORT_CLI` to test a specific executable. The Desktop integration test loads the actual GUI files with simulated host services and uses real HTTP requests against two isolated servers. `test:desktop` separately verifies registration in the installed, headless Desktop app (`OPENCODE_DESKTOP` overrides its path).

The TUI smoke test loads the actual package entrypoint, sends `/import` from the home screen, verifies displayed history, and pastes a second transcript from inside a session. It then opens `/import history`, repeats the file import with Ctrl+R, and removes every entry with Ctrl+D; three removal cycles prove that exactly three imports were recorded, and the repeated import proves that entries are listed newest first. Last, it edits the open session with `/import-edit`, checks that the same session is shown again with its subagent session, continues it, and runs `/undo`. It compares screen text with whitespace removed, because OpenCode draws styled titles and key hints without literal spaces in the output stream. Screen output is cumulative, so later steps only trust text emitted after a marker, and waits are tied to observable results (a session appearing on the server, its content being drawn) rather than fixed delays. Set `OPENCODE_IMPORT_PACKAGE` to an installed package directory to exercise a packed installation.
