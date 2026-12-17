import type { Destination, Transcript } from "../src/types"
import type { SessionTransferData } from "@opencode/client"
import { zeroUsage } from "../src/transfer"

export const destination: Destination = { projectID: "fixture", location: { directory: "C:\\fixture" }, agent: "build", model: { providerID: "fixture", id: "echo" } }
export const transcript: Transcript = {
  format: "opencode-transcript", version: 1, title: "Fixture",
  messages: [{ role: "user", content: "Hello\n  exact text\n" }, { role: "assistant", content: "Reply ✓ こんにちは" }],
}

export function nativeFixture(): SessionTransferData {
  return {
    info: { id: "ses_source", projectID: "source", location: { directory: "C:\\source" }, cost: 0.25, tokens: zeroUsage(), time: { created: 1000, updated: 2000 }, title: "Native fixture", parentID: "ses_missing", permissions: [{ action: "*", resource: "*", effect: "allow" }] },
    messages: [
      { id: "msg_user", type: "user", text: "Inspect the file", time: { created: 1000 }, files: [{ mime: "text/plain", data: "aGVsbG8=", source: { type: "inline" }, name: "note.txt" }] },
      { id: "msg_answer", type: "assistant", agent: "source-agent", model: { providerID: "missing-provider", id: "old-model" }, time: { created: 1001, completed: 1002 }, finish: "tool-calls", content: [
        { type: "text", text: "Inspection result" },
        { type: "tool", id: "call_source", name: "read", time: { created: 1001, completed: 1002 }, state: { status: "completed", input: { path: "note.txt" }, content: [{ type: "text", text: "hello" }] } },
      ] },
      { id: "msg_compact", type: "compaction", status: "completed", reason: "manual", time: { created: 1003 }, summary: "We inspected the file. User asked to inspect note.txt." },
      { id: "msg_location", type: "location-switched", time: { created: 1004 }, location: { directory: "C:\\old-location" }, projectID: "old" },
      { id: "msg_agent", type: "agent-switched", time: { created: 1005 }, agent: "source-agent" },
      { id: "msg_model", type: "model-switched", time: { created: 1006 }, model: { providerID: "missing-provider", id: "old-model" } },
    ],
  }
}
