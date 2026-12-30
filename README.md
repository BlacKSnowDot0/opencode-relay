<p align="center">
  <img src="media/relay.png" alt="Relay for OpenCode — Take the good parts with you." width="100%">
</p>

# Relay for OpenCode: session editor and chat importer

**Edit the context however you want.** Relay is an OpenCode plugin for editing session history and importing chats from Claude Code, Codex CLI, ChatGPT, and Oh My Pi.

Insert a message, revise a saved system update, or correct a tool result. Changes are saved to the same session, with the later messages intact. Importing a file always creates a new session.

<p align="center">
  <a href="#install">Install</a> &nbsp;·&nbsp;
  <a href="#supported-chat-imports">Supported imports</a> &nbsp;·&nbsp;
  <a href="media/relay-demo.mp4">Watch the walkthrough</a> &nbsp;·&nbsp;
  <a href="#try-it-in-a-minute">Try the example</a> &nbsp;·&nbsp;
  <a href="docs/guide.md">User guide</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">Changelog</a>
</p>

## Install

```sh
opencode plugin add github:BlacKSnowDot0/opencode-relay#v0.7.0
```

This installs the prebuilt plugin globally for **OpenCode Desktop and the TUI** and stays on this [release](https://github.com/BlacKSnowDot0/opencode-relay/releases). Use `#main` instead to follow every update. See [switching versions](docs/guide.md#install-from-github). No npm account or build step is required.

In Desktop, approve Relay in **Settings → Extensions → Plugins**. Local file imports use [Node.js 22+](https://nodejs.org/) on your PATH. Requires OpenCode 2.7.0 or a later 2.x release.

Run **`/import-edit`** in an idle session to edit its history, or **`/import`** to bring in another conversation. If you already use a local copy of `opencode-import`, remove its config entry before installing. [Manual setup and permissions](docs/guide.md#install-from-this-checkout)

## “You’re absolutely right!” (it’s still MySQL)

Early in the session, the model decided your project uses MySQL. You correct it. It agrees, then writes MySQL again, because that first message is still in its history. Fix the message, delete the argument and ask again.

<p align="center">
  <a href="media/relay-demo.mp4"><img src="media/preview.gif" alt="A model keeps writing MySQL after being told the project uses Postgres. Relay edits the original message, removes the argument and saves the same session. Asked again, the model writes Postgres." width="880"></a>
</p>

<p align="center"><sub><a href="media/relay-demo.mp4">Watch in full quality</a> · <a href="examples/stuck-on-mysql.json">Get the example</a> · Recorded in the real OpenCode TUI. A local script stands in for the model and picks its reply from the history it receives. <a href="scripts/demo">See how</a>.</sub></p>

## Try it in a minute

Download [stuck-on-mysql.json](examples/stuck-on-mysql.json) using GitHub’s **Download raw file** button. Open it with `/import` in Desktop and select **Import copy**.

1. In the new session, run `/import-edit` and select row 2.
2. Change “This project uses MySQL.” to “This project uses Postgres.”
3. Select row 4 and click **Keep through here** to drop the argument below it.
4. Click **Save changes**. The same session reopens. Ask for the query again.

Relay can also correct saved tool results, such as an outdated file the model read. An [integration test](integration/mid-chat.test.ts) checks that the correction reaches the next prompt and all 20 later messages survive.

Want to try a Claude Code import? Open [checkout.jsonl](examples/checkout.jsonl), exclude the settings tangent in turn 5 and revise the retry advice in turn 3. The [integration test](integration/checkout.test.ts) checks which messages reach the next prompt.

## Supported chat imports

To import a Claude Code or Codex CLI session into OpenCode, run `/import`, choose **Open a conversation file** in Desktop, and select the `.jsonl` file. For ChatGPT, unzip your export and open `conversations.json`.

| From | Open this | What comes along |
| :--- | :--- | :--- |
| **OpenCode** | Idle session or native JSON export | Native history, subject to [compatibility rules](docs/compatibility.md) |
| **Claude Code** | Session `.jsonl` | Main dialogue in file order |
| **Codex CLI** | Rollout `.jsonl` | User and assistant response text |
| **Oh My Pi** | Session `.jsonl` | Last recorded branch, or linear history for unlinked logs |
| **ChatGPT** | Extracted `conversations.json` | Pick a conversation and bring its active branch |
| **Markdown** | [`.md` example](examples/conversation.md) | `## User` and `## Assistant` turns |
| **Portable JSON** | [Transcript v1](examples/conversation.transcript.json) | Roles, content, optional title and timestamps |

> [!IMPORTANT]
> `/import-edit` changes the session itself. OpenCode has no way to change a stored message, so Relay backs up the session and its subagent sessions, deletes them, and imports them again under the same IDs. If that fails, it puts the originals back. [How it works and when it refuses](docs/guide.md#edit-a-session-in-place)
>
> Relay labels changed tool outputs. It never reruns the tool or changes the underlying file. When you import a native session as a copy, excluding any row makes that copy text-only. External adapters import **dialogue text only**.

## OpenCode session editing and import commands

| I want to… | Use |
| :--- | :--- |
| Revise the current idle conversation | `/import-edit` |
| Bring in a file | `/import "./handoff.md"` |
| Paste a transcript | `/import paste` |
| Edit a copy and keep the original | `/import session ses_example` |
| Reopen a copy or repeat an import | `/import history` |
| Check an interrupted import or edit | `/import recover` |
| Cancel a pending import | `/import-cancel` |

**Desktop** always opens review. Select a row and click **Add before** or **Add after**. Choose **User**, **Assistant**, or, for native sessions, **System update**. To edit an existing update, search for `system update` and revise its text. These are saved session records; live OpenCode settings and instructions stay unchanged.

Use **Keep from here** and **Keep through here** to select a range. To copy across servers, choose **Import conversation to server…** from the command palette.

**TUI** offers **Add message at end** in `/import-edit` and **Add before** or **Add after** on each turn. Use `/import-edit ./handoff.md` or `/import-edit paste` to review a transcript first. External formats always open review.

## Before you import

- **Trust the source.** Text you import can influence later model responses. A native copy can include records beyond the dialogue shown in the preview.
- **Check the destination.** Desktop reads local files on your machine. Selecting a remote destination sends the imported data there. Import itself makes no model request and does not replay historical tools.
- **Check file size.** The default limit is 10 MiB for the entire input and separately for the prepared transfer. Extract archives first. [Configure the limit](docs/guide.md#options).
- **Know what’s saved.** History records titles, paths or session IDs, destinations and times. Repeating an import rereads the source. Editing a session also keeps a backup of the full conversation on your machine, readable only by you: the five newest for up to 30 days, and unfinished ones until you recover or dismiss them.

<details>
<summary><strong>Validate a transcript offline</strong></summary>

```sh
node dist/validate-cli.js validate examples/checkout.jsonl --json
```

The validator checks one conversation at a time. For multi-chat exports, choose a conversation in Relay. See the [authoring guide](docs/session-authoring.md) and [JSON Schema](schemas/transcript-v1.schema.json).

</details>

<details>
<summary><strong>Develop and test</strong></summary>

From a checkout with Node.js 22+ and [Bun](https://bun.sh/):

```sh
npm ci
bun run typecheck
bun run test
bun run compile
bun run test:integration
bun run test:tui
bun run test:desktop
```

The integration suite uses isolated OpenCode servers and a local recording provider. Desktop registration runs in the headless app; editor interaction tests use simulated host services. See [development notes](docs/guide.md#development).

If an export fails, include the source app version, your OpenCode version and a small synthetic reproduction. Please keep real transcripts and credentials out of issues.

</details>

---

[MIT license](LICENSE) · [Roadmap](ROADMAP.md) · Independent plugin for OpenCode
