import {
  fail,
  isRecord,
  MAX_MESSAGES,
  parseTranscript2,
  parseNative2
} from "./chunk-55f1z0qn.js";

// src/review.ts
import { randomUUID } from "node:crypto";
var marker = `[Relay: edited historical output; not re-run]
`;
var marked = (text) => text.startsWith(marker) ? text : marker + text;
function nativeRows(data) {
  const rows = [];
  const positions = [];
  const setters = [];
  let firstEdit = Infinity;
  for (const [index, message] of data.messages.entries()) {
    let add = function(row, apply) {
      if (positions.at(-1) === index)
        row.continues = true;
      positions.push(index);
      rows.push(row);
      setters.push((text) => {
        if (text === row.content)
          return;
        firstEdit = Math.min(firstEdit, index);
        apply(row.role === "tool" ? marked(text) : text);
        const prior = message.metadata?.["opencode-import"];
        message.metadata = { ...message.metadata, "opencode-import": {
          ...isRecord(prior) ? prior : {},
          edited: true,
          ...row.role === "tool" ? { editedToolOutput: true } : {}
        } };
      });
    };
    if (message.id === data.info.revert?.messageID)
      break;
    if (message.type === "user" || message.type === "system" || message.type === "synthetic")
      add({ role: message.type, content: message.text }, (text) => {
        message.text = text;
      });
    if (message.type === "shell" && message.status !== "running" && message.output) {
      const output = message.output;
      add({ role: "tool", tool: "shell", content: output.output }, (text) => {
        const size = Buffer.byteLength(text);
        message.output = { output: text, size, cursor: size, truncated: false };
      });
    }
    if (message.type !== "assistant")
      continue;
    for (const part of message.content) {
      if (part.type === "text")
        add({ role: "assistant", content: part.text }, (text) => {
          part.text = text;
        });
      if (part.type !== "tool")
        continue;
      const state = part.state;
      if (state.status !== "completed" && state.status !== "error")
        continue;
      if (state.status === "error") {
        add({ role: "tool", tool: `${part.name} error`, content: state.error.message }, (text) => {
          state.error.message = text;
        });
      }
      for (const item of state.content ?? []) {
        if (item.type === "text")
          add({ role: "tool", tool: part.name, content: item.text }, (text) => {
            item.text = text;
          });
      }
    }
  }
  return { rows, positions, setters, firstEdit: () => firstEdit };
}
function review2(document) {
  if (document.format !== "native")
    return {
      format: document.format,
      title: document.data.title,
      messages: document.data.messages,
      notice: ["markdown", "transcript"].includes(document.format) ? "" : "Text only · tool calls, attachments and hidden records are omitted."
    };
  return {
    format: "native",
    title: document.data.info.title,
    messages: nativeRows(document.data).rows,
    notice: "Edits keep later turns. Tool edits are labeled and never re-run. Excluding rows makes a text-only copy."
  };
}
function inserted(data, index, entry) {
  const created = data.messages[index]?.time.created ?? data.messages.at(-1)?.time.created ?? data.info.time.created;
  const base = { id: `msg_${randomUUID().replaceAll("-", "")}`, time: { created }, metadata: { "opencode-import": { authored: true } } };
  if (entry.role !== "assistant")
    return { ...base, type: entry.role, text: entry.content };
  return {
    ...base,
    type: "assistant",
    time: { created, completed: created },
    finish: "stop",
    agent: data.info.agent ?? "build",
    model: data.info.model ?? { providerID: "relay", id: "authored" },
    content: [{ type: "text", text: entry.content }]
  };
}
function editedCopy2(document, changes, additions = []) {
  const native = document.format === "native" ? structuredClone(document.data) : undefined;
  const fields = native ? nativeRows(native) : undefined;
  const rows = fields?.rows ?? review2(document).messages;
  if (!Array.isArray(additions) || additions.length > MAX_MESSAGES)
    fail("edit", "Invalid additions");
  const pending = new Map;
  for (const entry of additions) {
    if (!entry || !Number.isInteger(entry.at) || entry.at < 0 || entry.at > rows.length || !["user", "assistant", ...native ? ["system"] : []].includes(entry.role) || typeof entry.content !== "string" || !entry.content.trim())
      fail("edit", "Choose a valid position and role and enter message text");
    if (rows[entry.at]?.continues)
      fail("edit", "Insert before or after the entire assistant message");
    const list = pending.get(entry.at) ?? [];
    list.push(entry);
    pending.set(entry.at, list);
  }
  for (const [key, value] of Object.entries(changes)) {
    if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= rows.length || value !== null && typeof value !== "string")
      fail("edit", "Expected an existing review row and a text edit or exclusion");
  }
  if (native && fields && !Object.values(changes).includes(null)) {
    for (const [key, text] of Object.entries(changes))
      fields.setters[Number(key)](text);
    const insertions = new Map;
    let first = fields.firstEdit();
    for (const [at, list] of pending) {
      const index = at ? fields.positions[at - 1] + 1 : fields.positions[0] ?? 0;
      insertions.set(index, list);
      first = Math.min(first, index - 1);
    }
    for (const [index, message] of native.messages.entries()) {
      if (message.id === native.info.revert?.messageID)
        break;
      if (index > first && message.type === "compaction" && message.status === "completed") {
        native.messages[index] = {
          id: message.id,
          type: "compaction",
          reason: message.reason,
          time: message.time,
          status: "failed",
          error: { type: "import.edited", message: "An earlier turn changed; the original summary no longer applies." }
        };
      }
    }
    if (pending.size) {
      const result = [];
      for (let i = 0;i <= native.messages.length; i++) {
        for (const entry of insertions.get(i) ?? [])
          result.push(inserted(native, i, entry));
        if (i < native.messages.length)
          result.push(native.messages[i]);
      }
      native.messages = result;
    }
    return { format: "native", data: parseNative2(native) };
  }
  const messages = [];
  function append(row, edit) {
    if (edit === null)
      return;
    const content = edit ?? row.content;
    if (row.role === "tool") {
      messages.push({ role: "assistant", content: `[Historical tool output: ${row.tool}]
${edit === undefined ? content : marked(content)}` });
    } else if (row.role === "system" || row.role === "synthetic") {
      messages.push({ role: "assistant", content: `[Historical ${row.role} update]
${content}` });
    } else {
      messages.push({ role: row.role, content, ...row.timestamp && { timestamp: row.timestamp } });
    }
  }
  for (let i = 0;i <= rows.length; i++) {
    for (const entry of pending.get(i) ?? [])
      append(entry);
    if (i < rows.length)
      append(rows[i], changes[i]);
  }
  if (!messages.length)
    fail("edit", "Keep at least one turn");
  const title = document.format === "native" ? document.data.info.title : document.data.title;
  const data = parseTranscript2({ format: "opencode-transcript", version: 1, messages, ...title && { title } });
  return { format: "transcript", data, editedFrom: document.format };
}

export { review2, editedCopy2 };

//# debugId=02BB163359B6F76164756E2164756E21
