import {
  checkEdits,
  disableSummaries,
  inserted,
  insertionIndexes,
  marked,
  nativeRows
} from "./chunk-bbsgsyjp.js";
import {
  checkStructure,
  errorMessage,
  errorTag,
  fail,
  isRecord,
  parseNative
} from "./chunk-5eqe3x1r.js";

// src/arguments.ts
function tokenize(input) {
  const result = [];
  let value = "", quote = "", started = false;
  for (const char of input) {
    if (quote) {
      if (char === quote)
        quote = "";
      else
        value += char;
      started = true;
    } else if (char === '"' || char === "'" && !started) {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) {
        result.push(value);
        value = "";
        started = false;
      }
    } else {
      value += char;
      started = true;
    }
  }
  if (quote)
    fail("arguments", "Unclosed quoted argument", "$", 2);
  if (started)
    result.push(value);
  return result;
}
function parseArguments(input = "") {
  const tokens = tokenize(input);
  let title;
  const positional = [];
  let flags = true;
  for (let i = 0;i < tokens.length; i++) {
    const token = tokens[i];
    if (flags && token === "--") {
      flags = false;
      continue;
    }
    if (flags && token === "--title") {
      if (title !== undefined || !tokens[i + 1]?.trim())
        fail("arguments", "--title requires one nonempty value", "$", 2);
      title = tokens[++i];
    } else if (flags && token.startsWith("--"))
      fail("arguments", `Unknown option ${token}`, "$", 2);
    else
      positional.push(token);
  }
  if (!positional.length)
    return { kind: "pick", title };
  if (positional.length === 1 && ["paste", "recover", "history"].includes(positional[0]))
    return { kind: positional[0], title };
  if (positional[0] === "session" && positional.length === 2)
    return { kind: "session", value: positional[1], title };
  if (positional[0] === "session")
    fail("arguments", "session requires one session ID; use ./session for a file with that name", "$", 2);
  if (positional.length === 1)
    return { kind: "file", value: positional[0], title };
  fail("arguments", 'Usage: /import ["path" | session <id> | paste | history | recover] [--title "Title"]', "$", 2);
}

// src/backup.ts
import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
var ID = /^\d{8}T\d{6}-[0-9a-f]{12}$/;
var KEEP = 5;
var DAY_MS = 86400000;
var KEEP_MS = 30 * DAY_MS;
var createdAt = (id) => Date.parse(id.slice(0, 15).replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)$/, "$1-$2-$3T$4:$5:$6Z"));
function backupDirectory(env = process.env, home = homedir()) {
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode-relay", "backups");
}

class Backups {
  directory;
  constructor(directory = backupDirectory()) {
    this.directory = directory;
  }
  path(id) {
    if (typeof id !== "string" || !ID.test(id))
      fail("backup", "Invalid backup ID");
    return join(this.directory, `${id}.json`);
  }
  async write(input) {
    if (!isRecord(input) || !Array.isArray(input.sessions) || !input.sessions.length || typeof input.serverID !== "string")
      fail("backup", "Expected the sessions to back up and their server");
    const root = input.sessions.map((session) => parseNative(session))[0];
    const created = Date.now();
    const id = `${new Date(created).toISOString().slice(0, 19).replace(/[-:]/g, "")}-${randomBytes(6).toString("hex")}`;
    const path = this.path(id);
    const text = JSON.stringify({
      version: 1,
      id,
      created,
      sessionID: root.info.id,
      title: root.info.title ?? "Untitled",
      serverID: input.serverID,
      serverLabel: input.serverLabel,
      extras: input.extras,
      sessions: input.sessions
    });
    const temporary = `${path}.tmp`;
    try {
      await mkdir(this.directory, { recursive: true, mode: 448 });
      await chmod(this.directory, 448);
      const file = await open(temporary, "wx", 384);
      try {
        await file.writeFile(text);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, path);
      await this.syncDirectory();
      if (await readFile(path, "utf8") !== text)
        fail("backup", "The backup does not match what was written");
    } catch (error) {
      await Promise.allSettled([rm(temporary, { force: true }), rm(path, { force: true })]);
      fail("backup", `The original could not be backed up, so nothing was changed: ${errorMessage(error)}`);
    }
    return { id, path };
  }
  async read(id) {
    const path = this.path(id);
    let value;
    try {
      value = JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
      fail("backup", `Cannot read the backup at ${path}: ${errorMessage(error)}`);
    }
    if (!isRecord(value) || value.id !== id || !Array.isArray(value.sessions) || !value.sessions.length)
      fail("backup", `Unexpected backup contents at ${path}`);
    return {
      id,
      path,
      created: Number(value.created),
      sessionID: String(value.sessionID),
      title: String(value.title),
      serverID: String(value.serverID),
      ...typeof value.serverLabel === "string" ? { serverLabel: value.serverLabel } : {},
      done: (await this.names()).includes(`${id}.done`),
      sessions: value.sessions.map((session) => parseNative(session)),
      extras: value.extras ?? {}
    };
  }
  async syncDirectory() {
    try {
      const directory = await open(this.directory, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch {}
  }
  async names() {
    try {
      return await readdir(this.directory);
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code ?? ""))
        return [];
      throw error;
    }
  }
  async list() {
    return this.load(() => true);
  }
  async unfinished() {
    return this.load((done) => !done);
  }
  async load(wanted) {
    const names = new Set(await this.names());
    const ids = [...names].filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).filter((id) => ID.test(id) && wanted(names.has(`${id}.done`)));
    const entries = await Promise.all(ids.sort().reverse().map(async (id) => {
      try {
        const { sessions: _, extras: __, ...info } = await this.read(id);
        return [info];
      } catch {
        return [];
      }
    }));
    return entries.flat();
  }
  async done(id) {
    this.path(id);
    await writeFile(join(this.directory, `${id}.done`), "", { mode: 384 });
    try {
      await this.prune();
    } catch {}
  }
  async discard(id) {
    await rm(this.path(id), { force: true });
  }
  async prune(now = Date.now()) {
    const names = await this.names();
    for (const name of names) {
      const id = name.slice(0, -9);
      if (name.endsWith(".json.tmp") && ID.test(id) && now - createdAt(id) > DAY_MS)
        await rm(join(this.directory, name), { force: true });
    }
    const done = names.filter((name) => name.endsWith(".done")).map((name) => name.slice(0, -5)).filter((id) => ID.test(id)).sort().reverse();
    for (const [index, id] of done.entries()) {
      if (index < KEEP && now - createdAt(id) < KEEP_MS)
        continue;
      await rm(this.path(id), { force: true });
      await rm(join(this.directory, `${id}.done`), { force: true });
    }
  }
}

// src/transfer.ts
import { createHash, randomBytes as randomBytes2, randomUUID } from "node:crypto";
var META = "opencode-import";
var ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
var lastIDTimestamp = 0;
var idCounter = 0;
function ascendingID(prefix) {
  const timestamp = Date.now();
  if (timestamp !== lastIDTimestamp) {
    lastIDTimestamp = timestamp;
    idCounter = 0;
  }
  idCounter++;
  const value = BigInt(timestamp) * 0x1000n + BigInt(idCounter);
  let time = "";
  for (let index = 0;index < 6; index++)
    time += Number(value >> BigInt(40 - 8 * index) & 0xffn).toString(16).padStart(2, "0");
  return `${prefix}_${time}${Array.from(randomBytes2(14), (byte) => ID_CHARS[byte % 62]).join("")}`;
}
var id = ascendingID;
var zeroUsage = () => ({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } });
function canonical(value) {
  checkStructure(value);
  function encode(item) {
    if (Array.isArray(item))
      return `[${item.map(encode).join(",")}]`;
    if (item && typeof item === "object")
      return `{${Object.entries(item).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${encode(v)}`).join(",")}}`;
    return JSON.stringify(item);
  }
  return encode(value);
}
function fingerprint(value) {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
var TIME_KEYS = new Set(["created", "completed", "streamed", "ran", "firstToken"]);
function walkTimes(value, fn) {
  if (Array.isArray(value)) {
    for (const child of value)
      walkTimes(child, fn);
    return;
  }
  if (!isRecord(value))
    return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "metadata")
      continue;
    if (key === "time" && isRecord(child)) {
      for (const field of Object.keys(child))
        if (TIME_KEYS.has(field) && typeof child[field] === "number")
          fn(child, field);
    }
    walkTimes(child, fn);
  }
}
function rebaseTimes(messages, now) {
  let latest = -Infinity;
  for (const message of messages)
    walkTimes(message, (record, key) => {
      latest = Math.max(latest, record[key]);
    });
  if (!Number.isFinite(latest))
    return 0;
  const shift = now - latest;
  if (shift === 0)
    return 0;
  for (const message of messages)
    walkTimes(message, (record, key) => {
      record[key] = record[key] + shift;
    });
  return shift;
}
function hostedText(part, label = "Imported hosted tool") {
  const { state } = part;
  const result = state.status === "running" || state.status === "streaming" ? "Interrupted before a result was recorded." : [state.status === "error" ? state.error.message : "", ...(state.content ?? []).map((content) => content.type === "text" ? content.text : `[File: ${content.name ?? content.mime}] ${content.uri}`)].filter(Boolean).join(`
`);
  return { type: "text", text: `[${label}: ${part.name} (${part.id})]
Input: ${typeof state.input === "string" ? state.input : canonical(state.input)}
Result:
${result}` };
}
function normalizeMessage(source, now, notes, model) {
  let message = structuredClone(source);
  message.id = id("msg");
  const previous = source.metadata?.[META];
  const original = isRecord(previous) ? structuredClone(previous) : {};
  original.id ??= source.id;
  const copies = Array.isArray(original.copyIDs) ? original.copyIDs.filter((item) => typeof item === "string") : [];
  original.copyIDs = [...copies, source.id];
  const archive = (key, value) => {
    if (value === undefined)
      return;
    if (!(key in original))
      original[key] = structuredClone(value);
    else if (canonical(original[key]) !== canonical(value)) {
      const revisions = Array.isArray(original.revisions) ? original.revisions : [];
      original.revisions = [...revisions, { key, value: structuredClone(value), copiedFrom: source.id }];
    }
  };
  if (message.type === "assistant") {
    const legacyAssistant = message;
    archive("model", message.model);
    if (canonical(message.model) !== canonical(model)) {
      message.model = structuredClone(model);
      notes.add("Assistant turns were relabeled with the destination model; original models are archived in provenance.");
    }
    archive("snapshot", message.snapshot);
    archive("native", message.native);
    archive("providerState", legacyAssistant.providerState);
    archive("retry", message.retry);
    archive("credentialID", message.credentialID);
    if (message.snapshot)
      notes.add("Filesystem snapshot references were archived as provenance; file undo is unavailable for imported turns.");
    if (message.native || legacyAssistant.providerState !== undefined)
      notes.add("Provider continuation state was archived; the next turn uses the destination model.");
    delete message.snapshot;
    delete message.native;
    delete legacyAssistant.providerState;
    delete message.retry;
    delete message.credentialID;
    const contentState = {};
    message.content = message.content.map((part, index) => {
      if (part.type === "tool") {
        const legacyTool = part;
        if (part.executed === true) {
          contentState[`${index}.hosted`] = structuredClone(part);
          notes.add("Provider-hosted tool calls were converted to historical text so they can continue on the destination model.");
          return hostedText(part);
        }
        if (part.native) {
          contentState[String(index)] = structuredClone(part.native);
          delete part.native;
          notes.add("Provider continuation state was archived; the next turn uses the destination model.");
        }
        if (legacyTool.providerState !== undefined || legacyTool.providerResultState !== undefined) {
          contentState[String(index)] = JSON.parse(JSON.stringify({ providerState: legacyTool.providerState, providerResultState: legacyTool.providerResultState }));
          delete legacyTool.providerState;
          delete legacyTool.providerResultState;
          notes.add("Provider continuation state was archived; the next turn uses the destination model.");
        }
        if (part.state.status === "running" || part.state.status === "streaming") {
          contentState[`${index}.unfinished`] = structuredClone(part.state);
          const input = part.state.status === "running" ? part.state.input : {};
          part.state = { status: "error", input, error: { type: "import.interrupted", message: "This tool call was unfinished in the imported transcript." } };
          part.time.completed = Math.max(now, part.time.created);
          notes.add("Unfinished tools were recorded as interrupted historical calls.");
        }
        if (part.state.status === "completed" || part.state.status === "error") {
          part.state.content = part.state.content?.map((content, i) => {
            if (content.type !== "file" || content.uri.startsWith("data:"))
              return content;
            contentState[`${index}.file.${i}`] = structuredClone(content);
            notes.add("External tool-file links were retained as text; their contents are not embedded in the export.");
            return { type: "text", text: `[Imported file: ${content.name ?? content.mime}] ${content.uri}` };
          });
        }
      } else {
        const legacyPart = part;
        if (part.native) {
          contentState[String(index)] = structuredClone(part.native);
          delete part.native;
          notes.add("Provider continuation state was archived; the next turn uses the destination model.");
        }
        if (legacyPart.state !== undefined || legacyPart.providerState !== undefined) {
          contentState[String(index)] = structuredClone(legacyPart.state ?? legacyPart.providerState);
          delete legacyPart.state;
          delete legacyPart.providerState;
          notes.add("Provider continuation state was archived; the next turn uses the destination model.");
        }
      }
      return part;
    });
    if (message.finish === "tool-calls" && !message.content.some((part) => part.type === "tool"))
      message.finish = "stop";
    if (Object.keys(contentState).length)
      archive("contentState", contentState);
    if (message.time.completed === undefined) {
      archive("time", message.time);
      message.time.completed = Math.max(now, message.time.created);
      message.finish ??= "stop";
      notes.add("Unfinished assistant text was preserved as a completed historical turn.");
    }
  } else if (message.type === "model-switched") {
    archive("model", message.model);
    if (canonical(message.model) !== canonical(model)) {
      message.model = structuredClone(model);
      notes.add("Model selection records were relabeled with the destination model; original models are archived in provenance.");
    }
  } else if (message.type === "compaction") {
    if (message.status === "running") {
      archive("unfinishedCompaction", source);
      message = { id: message.id, type: "compaction", status: "failed", time: message.time, reason: message.reason, error: { type: "import.interrupted", message: "Compaction was unfinished at export." } };
      notes.add("Unfinished compactions were recorded as interrupted; prior history remains available.");
    } else if (message.status === "completed") {
      const legacyCompaction = message;
      const recent = typeof legacyCompaction.recent === "string" ? legacyCompaction.recent : undefined;
      if (recent !== undefined) {
        archive("recent", recent);
        delete legacyCompaction.recent;
        if (recent.trim())
          message.summary = message.summary.trim() ? `${message.summary}

${recent}` : recent;
      }
      const nativeWindow = isRecord(message.native) && message.native.messages !== undefined || legacyCompaction.providerContext !== undefined;
      if (nativeWindow || !message.summary.trim()) {
        archive("nativeCheckpoint", source);
        message = {
          id: message.id,
          type: "compaction",
          status: "failed",
          reason: message.reason,
          time: message.time,
          ...message.cost !== undefined ? { cost: message.cost } : {},
          ...message.tokens ? { tokens: message.tokens } : {},
          error: { type: "import.checkpoint", message: "Provider checkpoint archived; preceding conversation remains active." }
        };
        notes.add("Provider-native or empty checkpoints were made non-bounding; continuation uses the preceding transcript and any earlier text summary.");
      } else {
        archive("native", message.native);
        archive("credentialID", message.credentialID);
        archive("providerState", legacyCompaction.providerState);
        if (message.native || legacyCompaction.providerState !== undefined)
          notes.add("Compaction provider state was archived; its text summary remains active.");
        delete message.native;
        delete message.credentialID;
        delete legacyCompaction.providerState;
        delete legacyCompaction.providerContext;
      }
    }
  } else if (message.type === "shell") {
    archive("shellID", message.shellID);
    if (message.status === "running") {
      archive("status", message.status);
      message.status = "killed";
      message.time.completed = Math.max(now, message.time.created);
      notes.add("Running shell records were marked interrupted without executing them.");
    }
  }
  message.metadata = { ...source.metadata, [META]: { ...original } };
  return message;
}
function prepareImport(document, destination, options = {}) {
  checkStructure(document);
  const now = options.now ?? Date.now();
  const sessionID = id("ses");
  const operationID = randomUUID();
  const hash = fingerprint(document);
  const notes = new Set;
  const sourceInfo = document.format === "native" ? document.data.info : undefined;
  const title = options.title ?? sourceInfo?.title ?? (document.format !== "native" ? document.data.title : undefined) ?? options.fallbackTitle ?? "Imported conversation";
  let messages;
  let revertedMessages;
  let timeShift = 0;
  if (document.format === "native") {
    const source = parseNative(document.data);
    if (source.messages.some((m) => m.type === "compaction" && m.status === "failed" && m.error.type === "import.edited")) {
      notes.add("A summary created after an edited turn was disabled so the corrected history stays in context.");
    }
    let active = source.messages;
    if (source.info.revert) {
      const boundary = active.findIndex((message) => message.id === source.info.revert.messageID);
      if (boundary < 0)
        fail("revert_boundary", "Staged revert boundary is missing", "$.info.revert.messageID");
      revertedMessages = structuredClone(active.slice(boundary));
      active = active.slice(0, boundary);
      notes.add(`${revertedMessages.length} staged-undone records were archived outside active history.`);
    }
    active = active.map((message) => structuredClone(message));
    timeShift = rebaseTimes(active, now);
    if (timeShift !== 0)
      notes.add("Message timestamps were rebased to end at import time; relative gaps are preserved and the shift is recorded in session metadata.");
    messages = active.map((message) => normalizeMessage(message, now, notes, destination.model));
    const previousLocation = messages.findLast((message) => message.type === "location-switched");
    if (previousLocation?.type === "location-switched" && previousLocation.location.directory !== destination.location.directory) {
      messages.push({
        id: id("msg"),
        type: "location-switched",
        time: { created: now },
        location: destination.location,
        projectID: destination.projectID,
        previous: { location: previousLocation.location },
        metadata: { [META]: { destinationTransition: true } }
      });
      notes.add("A final directory transition identifies the destination as the current working directory.");
    }
  } else {
    messages = document.data.messages.map((message, i) => {
      const created = message.timestamp ? Date.parse(message.timestamp) : now - document.data.messages.length + i;
      const base = { id: id("msg"), time: { created }, metadata: { [META]: { authored: true, usage: "unknown" } } };
      return message.role === "user" ? { ...base, type: "user", text: message.content } : {
        ...base,
        type: "assistant",
        agent: destination.agent,
        model: destination.model,
        content: [{ type: "text", text: message.content }],
        finish: "stop",
        time: { created, completed: created },
        metadata: { [META]: { authored: true, usage: "unknown", originalModel: "unknown" } }
      };
    });
    if (document.data.messages.some((message) => message.timestamp !== undefined)) {
      timeShift = rebaseTimes(messages, now);
      if (timeShift !== 0)
        notes.add("Message timestamps were rebased to end at import time; relative gaps are preserved and the shift is recorded in session metadata.");
    }
  }
  const data = {
    info: {
      id: sessionID,
      projectID: destination.projectID,
      location: destination.location,
      title,
      agent: destination.agent,
      model: destination.model,
      cost: sourceInfo?.cost ?? 0,
      tokens: sourceInfo?.tokens ?? zeroUsage(),
      time: { created: now, updated: now },
      metadata: {
        [META]: {
          operationID,
          fingerprint: hash,
          format: document.format,
          importedAt: now,
          ...document.format !== "native" && document.editedFrom ? { editedFrom: document.editedFrom } : {},
          ...sourceInfo ? { source: sourceInfo } : { usage: "unknown" },
          ...timeShift !== 0 ? { timeShift } : {},
          ...revertedMessages ? { revertedMessages } : {}
        }
      }
    },
    messages
  };
  parseNative(data);
  return {
    data,
    notes: [...notes],
    pending: { operationID, sessionID, fingerprint: hash, historyFingerprint: fingerprint(messages), destination: destination.location.directory, title, count: messages.length, created: now }
  };
}

// src/replace.ts
import { randomBytes as randomBytes3 } from "node:crypto";
var random = (size) => Array.from(randomBytes3(size), (byte) => ID_CHARS[byte % 62]).join("");
var clock = (id2) => /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(id2 ?? "") ? BigInt(`0x${id2.slice(4, 16)}`) : undefined;
var stamped = (value) => `msg_${value.toString(16).padStart(12, "0")}${random(14)}`;
function idBetween(before, after, share) {
  const low = clock(before), high = clock(after);
  if (low !== undefined && high !== undefined && high - low > share)
    return stamped(low + (high - low) / (share + 1n));
  if (low !== undefined && after === undefined)
    return stamped(low + 1n);
  if (high !== undefined && before === undefined && high > share)
    return stamped(high - share);
  let base = before ?? "msg_";
  if (after === undefined || base >= after)
    return base + random(8);
  while (base.length < after.length) {
    const next = base + random(8);
    if (next < after)
      return next;
    if (after[base.length] > "-")
      return `${base}-${random(8)}`;
    base += after[base.length];
  }
  return (before ?? "msg_") + random(8);
}
function detach(message, notes) {
  message.content = message.content.flatMap((part) => {
    if (part.type === "reasoning") {
      notes.add("Reasoning saved with an edited reply was removed, because it described the original text.");
      return [];
    }
    if (part.type === "tool" && part.executed === true) {
      notes.add("Provider-hosted tool calls in an edited reply were kept as text.");
      return [hostedText(part, "Hosted tool")];
    }
    delete part.native;
    return [part];
  });
}
function exclude(data, targets, excluded) {
  const dropped = new Set, rewritten = new Set;
  for (const row of excluded) {
    const { index, part, item } = targets[row];
    if (!part) {
      dropped.add(index);
      continue;
    }
    const message = data.messages[index];
    if (!message.content.includes(part))
      continue;
    if (part.type !== "tool" || targets.every((target, i) => target.part !== part || excluded.has(i))) {
      message.content = message.content.filter((other) => other !== part);
      rewritten.add(index);
    } else if (part.state.status === "error" && item === part.state.error)
      part.state.error.message = marked("Removed.");
    else if (part.state.status === "completed" || part.state.status === "error") {
      part.state.content = part.state.content?.filter((other) => other !== item);
    }
  }
  return { dropped, rewritten };
}
function replaceHistory(original, changes = {}, additions = [], title) {
  const data = structuredClone(original);
  const notes = new Set;
  if (title !== undefined && title !== original.info.title) {
    if (typeof title !== "string" || !title.trim())
      fail("edit", "Enter a session title");
    data.info.title = title.trim();
  }
  const { rows, targets, setters, firstEdit } = nativeRows(data);
  const pending = checkEdits(rows, changes, additions, true);
  const excluded = new Set(Object.keys(changes).filter((key) => changes[key] === null).map(Number));
  if (rows.length > 0 && excluded.size === rows.length && !additions.length)
    fail("edit", "Keep at least one turn");
  const rewritten = new Set, touched = new Set;
  for (const [key, text] of Object.entries(changes)) {
    const row = Number(key), { index, part } = targets[row];
    if (text === rows[row].content)
      continue;
    touched.add(index);
    if (text === null)
      continue;
    if (rows[row].role !== "tool" && !text.trim())
      fail("edit", "Exclude the message instead of saving it empty");
    setters[row](text);
    if (part && (part.type === "text" || part.type === "tool" && part.executed === true))
      rewritten.add(index);
  }
  const first = Math.min(firstEdit(), ...[...excluded].map((row) => targets[row].index));
  const removal = exclude(data, targets, excluded);
  for (const index of touched) {
    const message = data.messages[index];
    if (message.type !== "assistant")
      continue;
    delete message.native;
    if (rewritten.has(index) || removal.rewritten.has(index))
      detach(message, notes);
    if (message.finish === "tool-calls" && !message.content.some((part) => part.type === "tool"))
      message.finish = "stop";
    if (!message.content.some((part) => part.type === "tool" || part.type === "text" && part.text.trim()))
      removal.dropped.add(index);
  }
  if ([...removal.dropped].some((index) => {
    const message = data.messages[index];
    return message.type === "assistant" && message.snapshot?.files?.length;
  })) {
    notes.add("Files changed by a removed reply keep those changes, and /undo no longer covers them.");
  }
  const insertions = insertionIndexes(data, targets, pending);
  if (disableSummaries(data, Math.min(first, ...[...insertions.keys()].map((index) => index - 1)))) {
    notes.add("A summary created after an edited turn was disabled so the corrected history stays in context.");
  }
  const messages = [];
  for (let index = 0;index <= data.messages.length; index++) {
    const list = insertions.get(index) ?? [];
    let next = index;
    while (removal.dropped.has(next))
      next++;
    for (const [i, entry] of list.entries()) {
      messages.push(inserted(data, index, entry, idBetween(messages.at(-1)?.id, data.messages[next]?.id, BigInt(list.length - i))));
    }
    if (index < data.messages.length && !removal.dropped.has(index))
      messages.push(data.messages[index]);
  }
  if (!messages.length)
    fail("edit", "Keep at least one turn");
  data.messages = messages;
  return { data: parseNative(data), notes: [...notes] };
}

// src/async.ts
function withAbort(work, signal) {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}

// src/opencode-adapter.ts
var SUPPORTED_VERSION = /^v?(?:2\.(?:[7-9]|[1-9]\d+)\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?|0\.0\.0-[0-9A-Za-z.-]+(?:\+[0-9A-Za-z.-]+)?)$/i;
var REGISTRY_TIMING = { intervalMs: 150, quietMs: 600, limitMs: 5000 };
function pause(ms, signal) {
  const timer = new Promise((resolve) => setTimeout(resolve, ms));
  return signal ? withAbort(timer, signal) : timer;
}
function resolution(registry) {
  return canonical([
    registry.directory,
    registry.projectID,
    registry.plugins,
    registry.agents.map((agent) => [agent.id, agent.mode, agent.hidden === true, agent.model ?? null]),
    registry.models.map((model) => [model.providerID, model.id, model.enabled === true]),
    registry.fallback ?? null
  ]);
}

class OpenCodeAdapter {
  client;
  timing;
  serverLabel;
  constructor(client, timing = REGISTRY_TIMING) {
    this.client = client;
    this.timing = timing;
  }
  async checkVersion(signal) {
    const info = await this.client.server.info({ signal });
    if (!SUPPORTED_VERSION.test(info.version.trim())) {
      fail("version", /^v?2\./.test(info.version.trim()) ? `Relay needs OpenCode 2.7.0 or later; the connected server is ${info.version}. Run "opencode upgrade", then restart OpenCode.` : `Relay supports OpenCode 2.7.0 and later 2.x releases; the connected server reports ${info.version}.`);
    }
    this.serverLabel = (info.urls ?? []).flatMap((url) => {
      try {
        return [new URL(url).origin];
      } catch {
        return [];
      }
    }).sort().join(", ") || undefined;
    return info;
  }
  async registry(location, signal) {
    const options = { signal };
    const read = async () => {
      const [resolved, agents, models, defaults, plugins] = await Promise.all([
        this.client.location.get({ location }, options),
        this.client.agent.list({ location }, options),
        this.client.model.list({ location }, options),
        this.client.model.default({ location }, options),
        this.client.plugin.list({ location }, options)
      ]);
      return {
        directory: resolved.directory,
        projectID: resolved.project.id,
        agents: agents.data,
        models: models.data,
        fallback: defaults.data ? { providerID: defaults.data.providerID, id: defaults.data.id } : undefined,
        plugins: plugins.data.length
      };
    };
    const started = Date.now();
    let current = await read();
    let stamp = resolution(current);
    let quiet = 0;
    const confirmation = current.plugins > 0 ? this.timing.intervalMs : this.timing.quietMs;
    while (!(current.plugins > 0 && quiet >= confirmation) && quiet < this.timing.quietMs && Date.now() - started < this.timing.limitMs) {
      await pause(this.timing.intervalMs, signal);
      const next = await read();
      const nextStamp = resolution(next);
      quiet = nextStamp === stamp ? quiet + this.timing.intervalMs : 0;
      stamp = nextStamp;
      current = next;
    }
    return current;
  }
  async destination(location, selection, signal) {
    const registry = await this.registry(location, signal);
    return OpenCodeAdapter.select(registry, selection);
  }
  static select(registry, selection) {
    const selectable = (agent2) => agent2.mode !== "subagent" && !agent2.hidden;
    const agent = selection.agent !== undefined ? registry.agents.find((a) => a.id === selection.agent && selectable(a)) : registry.agents.find(selectable);
    if (!agent)
      fail("agent", selection.agent !== undefined ? `Selected agent ${selection.agent} is unavailable as a primary agent` : "No primary agent is available at the destination");
    const pick = (candidate, strict) => {
      if (!candidate)
        return;
      const available = registry.models.find((item) => item.providerID === candidate.providerID && item.id === candidate.id && item.enabled);
      if (!available) {
        if (strict)
          fail("model", `Selected model ${candidate.providerID}/${candidate.id} is unavailable at the destination`);
        return;
      }
      if (candidate.variant !== undefined && !available.variants.some((variant) => variant.id === candidate.variant)) {
        if (candidate.variant === "default" || !strict)
          return { providerID: candidate.providerID, id: candidate.id };
        fail("model_variant", `Variant ${candidate.variant} is unavailable for ${candidate.providerID}/${candidate.id}`);
      }
      return candidate;
    };
    let model = selection.model ? pick(selection.model, !selection.inferred) : undefined;
    if (!model) {
      const fallback = agent.model ?? registry.fallback;
      if (!fallback)
        fail("model", "Select a model with /models before importing this conversation");
      model = pick(fallback, true);
    }
    return { location: { directory: registry.directory }, projectID: registry.projectID, agent: agent.id, model };
  }
  async export(sessionID, signal) {
    const transfer = this.client.experimental.session;
    for (let attempt = 0;attempt < 3; attempt++) {
      signal?.throwIfAborted();
      if ((await this.client.session.active({ signal }))[sessionID])
        fail("session_busy", "The source session is still running. Try again when it is idle.");
      const before = await this.client.session.get({ sessionID }, { signal });
      const first = parseNative(await transfer.export({ sessionID }, { signal }));
      const second = parseNative(await transfer.export({ sessionID }, { signal }));
      const after = await this.client.session.get({ sessionID }, { signal });
      if ((await this.client.session.active({ signal }))[sessionID])
        fail("session_busy", "The source session started running during export. Try again when it is idle.");
      if (fingerprint(before) === fingerprint(first.info) && fingerprint(first) === fingerprint(second) && fingerprint(second.info) === fingerprint(after))
        return second;
    }
    fail("source_changed", "The source changed while being exported. Try again when it is idle.");
  }
  async find(pending, signal) {
    let info;
    try {
      info = await this.client.session.get({ sessionID: pending.sessionID }, { signal });
    } catch (error) {
      if (errorTag(error) === "SessionNotFoundError")
        return;
      throw error;
    }
    const meta = info.metadata?.[META];
    if (info.id !== pending.sessionID || !isRecord(meta) || meta.operationID !== pending.operationID || meta.fingerprint !== pending.fingerprint) {
      fail("conflict", `Session ${pending.sessionID} does not belong to this import`);
    }
    return info;
  }
  async reconcile(pending, signal) {
    const info = await this.find(pending, signal);
    if (!info)
      return;
    const exported = await this.client.experimental.session.export({ sessionID: info.id }, { signal });
    if (fingerprint(exported.messages.slice(0, pending.count)) !== pending.historyFingerprint) {
      fail("readback", `Session ${info.id} exists, but its imported history differs. Inspect it using /sessions.`);
    }
    return info;
  }
  async commit(prepared, signal) {
    let info = await this.reconcile(prepared.pending, signal);
    if (info)
      return info;
    try {
      info = await this.client.experimental.session.import({ ...prepared.data, location: prepared.data.info.location }, { signal });
    } catch (error) {
      try {
        info = await this.reconcile(prepared.pending, AbortSignal.timeout(15000));
      } catch {}
      if (!info)
        throw error;
      return info;
    }
    if (info.id !== prepared.pending.sessionID)
      fail("identity", "Server returned an unexpected destination session ID");
    const verified = await this.reconcile(prepared.pending, AbortSignal.timeout(15000));
    if (!verified)
      fail("readback", `Imported session ${info.id} could not be read back. Use /import recover.`);
    return verified;
  }
}

export { parseArguments, Backups, canonical, fingerprint, prepareImport, replaceHistory, withAbort, OpenCodeAdapter };

//# debugId=8A7AE90E8853310F64756E2164756E21
