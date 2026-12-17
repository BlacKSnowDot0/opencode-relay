# Author a session for `/import`

Humans and agents use the same portable contract. Write a UTF-8 file, validate it, and give the user the file path and import command.

## Minimal document

```json
{
  "format": "opencode-transcript",
  "version": 1,
  "messages": [
    { "role": "user", "content": "Describe the task." },
    { "role": "assistant", "content": "Describe the context and next steps." }
  ]
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `format` | Yes | Exactly `opencode-transcript` |
| `version` | Yes | Exactly `1` |
| `messages` | Yes | Nonempty array in conversation order |
| `title` | No | Nonempty conversation title |
| `$schema` | No | Editor hint pointing to the bundled schema |
| `messages[].role` | Yes | `user` or `assistant` |
| `messages[].content` | Yes | String, including any Markdown/code |
| `messages[].timestamp` | No | RFC 3339 time with timezone, e.g. `2026-10-19T12:00:00Z` |

Unknown fields and roles produce validation errors. Message order follows the array; timestamps do not reorder messages. On import, timestamps are rebased so the newest message lands at import time (relative gaps preserved), so authored times only need to be plausible and ordered. Consecutive messages with the same role are supported. The final turn can have either role.

The importer generates session/message IDs, target project/location, completion timestamps, required usage counters, and agent/model placeholders for authored assistant turns. Original model/usage information is marked unknown. You can create a session without an OpenCode installation or account.

## Prompt template for an authoring agent

> Write `handoff.transcript.json` using opencode-transcript version 1. Set a descriptive title and an ordered messages array. Each message has a user or assistant role and string content. Put the task and requirements in user messages. Put established context, decisions, completed work, unresolved questions, and next steps in assistant messages. Label constructed handoffs as summaries and distinguish completed work from proposals. Keep code and multiline notes inside the content strings using JSON escaping. Supply only the portable fields listed in the authoring guide. Run `opencode-import validate handoff.transcript.json --json`, correct any errors, and return the file path and `/import` command.

For an existing conversation:

> Convert this conversation to opencode-transcript version 1. Preserve message text and role order exactly. Write a UTF-8 `.transcript.json` file, validate it, and return its path. If the source contains roles or attachments outside the portable contract, identify those records and ask how they should be represented instead of silently omitting them.

## Text escaping

Use a JSON serializer when creating the file programmatically. JSON strings encode newlines as `\n`, quotes as `\"`, and Windows backslashes as `\\`:

```json
{
  "format": "opencode-transcript",
  "version": 1,
  "title": "Implementation handoff",
  "messages": [
    {
      "role": "user",
      "content": "Work in C:\\projects\\cache. Find the function named \"updateItem\"."
    },
    {
      "role": "assistant",
      "content": "Constructed handoff summary:\n\nImplementation: pending.\nProposed code:\n```ts\nawait save(item)\ncache.delete(item.id)\n```\nNext: add a regression test."
    }
  ]
}
```

See [`agent-handoff.transcript.json`](../examples/agent-handoff.transcript.json) for a complete editable example.

## Validate and import

```sh
opencode-import validate handoff.transcript.json --json
```

Success:

```json
{"valid":true,"format":"transcript","title":"Task handoff","messageCount":2,"errors":[]}
```

Failure fields include a machine-readable `code`, JSON field `path`, and `message`, for example:

```json
{"valid":false,"errors":[{"code":"enum","path":"$.messages[1].role","message":"must be equal to one of the allowed values (user, assistant)"}]}
```

After validation, the user runs:

```text
/import ./handoff.transcript.json
```

The messages become history in a new session. Importing a final user turn does not send it as a live request; the user submits the next prompt to begin work.

The validator also accepts the structured Markdown format described in the README. It never downloads the `$schema` URL or connects to an OpenCode server.
