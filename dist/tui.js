import {
  Backups,
  OpenCodeAdapter,
  canonical,
  fingerprint,
  parseArguments,
  prepareImport,
  replaceHistory,
  withAbort
} from "./chunk-a7t2mywp.js";
import {
  editedCopy,
  review
} from "./chunk-bbsgsyjp.js";
import {
  DEFAULT_MAX_BYTES,
  checkSize,
  readSource
} from "./chunk-ebsg2dq4.js";
import {
  ConversationChoice,
  ImportError,
  errorMessage,
  errorTag,
  fail,
  parseDocument,
  parseNative
} from "./chunk-5eqe3x1r.js";

// src/tui.ts
import { Plugin } from "@opencode/plugin/tui";

// src/ui.ts
import { basename, extname } from "node:path";
import { randomUUID } from "node:crypto";

// src/command.ts
async function clearPending(store, operationID) {
  try {
    await store.remove(operationID);
  } catch {
    return "The session is available, but its pending record could not be cleared. Use /import recover to reconcile it.";
  }
}
async function importDocument(input) {
  const prepared = prepareImport(input.document, input.destination, input);
  prepared.pending.format = input.document.format;
  prepared.pending.source = input.source;
  prepared.pending.serverLabel = input.adapter.serverLabel;
  prepared.pending.phase = "prepared";
  checkSize(JSON.stringify(prepared.data), input.maxBytes ?? DEFAULT_MAX_BYTES);
  input.signal?.throwIfAborted();
  await input.store.put(prepared.pending);
  input.signal?.throwIfAborted();
  prepared.pending.phase = "sending";
  await input.store.put(prepared.pending);
  input.signal?.throwIfAborted();
  const session = await input.adapter.commit(prepared, input.signal);
  const note = await clearPending(input.store, prepared.pending.operationID);
  if (note)
    prepared.notes.push(note);
  return { session, prepared };
}

// src/in-place.ts
var RETRY_DELAYS = [100, 300, 1000, 3000, 5000];
var REQUEST_MS = 60000;
var PAGE = 100;
var timeout = () => ({ signal: AbortSignal.timeout(REQUEST_MS) });
var missing = (error) => errorTag(error) === "SessionNotFoundError";
var answered = (error) => ["ConflictError", "InvalidRequestError", "SessionNotFoundError", "UnauthorizedError", "MessageNotFoundError"].includes(errorTag(error) ?? "");
var count = (value, noun) => `${value} ${noun}${value === 1 ? "" : "s"}`;
var instead = (sessionID) => `Nothing was changed. To edit a copy instead, run /import session ${sessionID}.`;
var model = (info) => info.model && { ...info.model, variant: info.model.variant === "default" ? undefined : info.model.variant };
var filled = (value) => value && Object.keys(value).length ? value : undefined;
function restored(info) {
  const { created, archived, idle, busy } = info.time;
  return {
    id: info.id,
    parentID: info.parentID,
    fork: info.fork,
    projectID: info.projectID,
    location: info.location,
    title: info.title,
    agent: info.agent,
    model: model(info),
    cost: info.cost,
    tokens: info.tokens,
    metadata: filled(info.metadata),
    permissions: filled(info.permissions),
    created,
    archived,
    idle,
    busy: idle && busy ? Math.min(idle, busy) : undefined,
    outcome: idle ? info.outcome : undefined
  };
}
function basis({ info, messages }) {
  return canonical([info.id, info.parentID, info.location, info.agent, model(info), info.revert, filled(info.metadata), filled(info.permissions), messages]);
}
function snapshot({ info, messages }) {
  const { updated: _, viewed: __, ...time } = info.time;
  return fingerprint({ info: { ...info, time }, messages });
}
function holds(live, expected) {
  const size = expected.messages.length;
  if (canonical(live.messages.slice(0, size)) !== canonical(expected.messages))
    return;
  if (live.messages.length > size)
    return "continued";
  return canonical(restored(live.info)) === canonical(restored(expected.info)) ? "exact" : undefined;
}
var RUNNING = Symbol.for("opencode-import.in-place");
async function exclusive(run) {
  const shared = globalThis;
  if (shared[RUNNING])
    fail("busy", "Another session is still being saved. Try again in a moment.");
  shared[RUNNING] = true;
  try {
    return await run();
  } finally {
    shared[RUNNING] = false;
  }
}

class InPlaceEditor {
  adapter;
  backups;
  delays;
  client;
  constructor(adapter, backups, delays = RETRY_DELAYS) {
    this.adapter = adapter;
    this.backups = backups;
    this.delays = delays;
    this.client = adapter.client;
  }
  async check(original, signal) {
    await this.ready(original.info.id);
    await this.inspect([original, ...await this.descendants(original.info.id, signal)], signal);
  }
  async ready(sessionID) {
    if ((await this.backups.unfinished()).some((entry) => entry.sessionID === sessionID)) {
      fail("unfinished", "An earlier edit of this session did not finish. Run /import recover first.");
    }
  }
  save(input) {
    return exclusive(async () => {
      const { original, signal } = input;
      const sessionID = original.info.id;
      if (input.edited.info.id !== sessionID)
        fail("identity", "The edit belongs to another session");
      const live = await this.adapter.export(sessionID, signal);
      if (basis(live) !== basis(original))
        fail("source_changed", "The session changed while you were editing it, so nothing was saved. Open it for editing again.");
      const title = input.edited.info.title === original.info.title ? live.info.title : input.edited.info.title;
      if (canonical(input.edited.messages) === canonical(live.messages)) {
        if (title !== undefined && title !== live.info.title)
          await this.client.session.update({ sessionID, title }, { signal });
        return { session: await this.client.session.get({ sessionID }, { signal }), sessionIDs: [], notes: [] };
      }
      const edited = parseNative({ info: { ...live.info, title }, messages: input.edited.messages });
      await this.ready(sessionID);
      const originals = [live, ...await this.descendants(sessionID, signal)];
      const extras = await this.inspect(originals, signal);
      const backup = await this.backups.write({ sessions: originals, serverID: this.adapter.serverLabel ?? "unknown", serverLabel: this.adapter.serverLabel, extras });
      try {
        await this.rehearse([edited, ...originals], signal);
        await this.unchanged(originals, signal);
        signal?.throwIfAborted();
      } catch (error) {
        await this.backups.discard(backup.id).catch(() => {});
        throw error;
      }
      input.onReplace?.(originals.map((data) => data.info.id));
      const notes = new Set;
      try {
        await this.remove(originals);
        for (const data of [edited, ...originals.slice(1)])
          await this.place(data, extras[data.info.id], notes);
      } catch (error) {
        const kept = await this.rollBack(edited, originals, extras, notes, backup, error);
        if (!kept) {
          await this.backups.done(backup.id).catch(() => {});
          fail("save", `The edit could not be saved, and the original session was restored. ${errorMessage(error)}`);
        }
      }
      try {
        await this.backups.done(backup.id);
      } catch {
        notes.add(`The edit was saved, but its backup could not be marked as finished: ${backup.path}`);
      }
      return { session: await this.client.session.get({ sessionID }, timeout()).catch(() => edited.info), sessionIDs: originals.map((data) => data.info.id), notes: [...notes] };
    });
  }
  recover(id, signal) {
    return exclusive(async () => {
      const { sessions, extras, path } = await this.backups.read(id);
      const root = sessions[0];
      const present = await Promise.all(sessions.map((data) => this.exists(data.info.id, signal)));
      await this.projects(sessions.filter((_, i) => !present[i]), signal);
      if (!present[0] && root.info.parentID && !await this.exists(root.info.parentID, signal)) {
        fail("parent", `This session's parent is not on the connected server, so it cannot be restored here. Its backup is kept in ${path}.`);
      }
      signal?.throwIfAborted();
      const notes = new Set;
      for (const [i, data] of sessions.entries()) {
        if (!present[i])
          await this.place(data, extras[data.info.id], notes);
        else if (i === 0)
          await this.settle(data, extras[data.info.id], notes);
      }
      await this.backups.done(id);
      return {
        session: await this.client.session.get({ sessionID: root.info.id }, timeout()).catch(() => root.info),
        sessionIDs: sessions.map((data) => data.info.id),
        notes: [...notes],
        restored: present.filter((value) => !value).length
      };
    });
  }
  async children(parentID, signal) {
    const ids = [];
    let cursor;
    do {
      const page = await this.client.session.list(cursor ? { cursor, limit: PAGE } : { parentID, limit: PAGE }, { signal });
      ids.push(...page.data.map((session) => session.id));
      cursor = page.data.length ? page.cursor.next ?? undefined : undefined;
    } while (cursor);
    return ids;
  }
  async family(sessionID, signal) {
    const ids = [];
    const seen = new Set([sessionID]);
    for (const parent of seen) {
      for (const child of await this.children(parent, signal)) {
        if (seen.has(child))
          continue;
        seen.add(child);
        ids.push(child);
      }
    }
    return ids;
  }
  async descendants(sessionID, signal) {
    const result = [];
    for (const id of await this.family(sessionID, signal))
      result.push(await this.adapter.export(id, signal));
    return result;
  }
  async projects(sessions, signal) {
    const checked = new Map;
    for (const { info } of sessions) {
      const { directory } = info.location;
      if (!checked.has(directory)) {
        try {
          checked.set(directory, (await this.client.location.get({ location: { directory } }, { signal })).project.id);
        } catch (error) {
          signal?.throwIfAborted();
          fail("location", `The session's directory is not available: ${directory} (${errorMessage(error)}). Nothing was changed.`);
        }
      }
      if (checked.get(directory) !== info.projectID)
        fail("location", `${directory} no longer belongs to the session's project, so the session could not be written back. Nothing was changed.`);
    }
  }
  async inspect(sessions, signal) {
    const { client } = this, options = { signal };
    const root = sessions[0].info;
    const refuse = (reason) => fail("in_place", `${reason} ${instead(root.id)}`);
    await this.projects(sessions, signal);
    if (root.parentID && !await this.exists(root.parentID, signal))
      refuse("This session's parent no longer exists, and OpenCode needs it to save the session.");
    if (await client.experimental.session.side.metadata({ sessionID: root.id }, options))
      refuse("This is a /btw side thread, which OpenCode can only save as a regular session.");
    const jobs = (await client.experimental.job.list({ sessionID: root.id, descendants: true }, options)).filter((job) => job.status !== "cancelled");
    if (jobs.length)
      refuse(`This session has ${count(jobs.length, "background job")} that would be stopped or lose its result.`);
    const extras = {};
    const push = await client.experimental.push.get(options).catch(() => {
      signal?.throwIfAborted();
      return;
    });
    for (const { info, messages } of sessions) {
      const input = { sessionID: info.id };
      const whose = info.id === root.id ? "This session" : `Its subagent session "${info.title ?? info.id}"`;
      const [sides, inbox, permissions, forms, terminals, instructions] = await Promise.all([
        client.experimental.session.side.list(input, options),
        client.session.inbox.list(input, options),
        client.permission.list(input, options),
        client.session.form.list(input, options),
        client.experimental.persistentPty.list(input, options).catch((error) => {
          if (errorTag(error) === "ServiceUnavailableError")
            return [];
          throw error;
        }),
        client.experimental.session.instructions.entry.list(input, options)
      ]);
      if (sides.length)
        refuse(`${whose} has ${count(sides.length, "/btw side thread")}, which OpenCode would delete.`);
      if (inbox.length)
        refuse(`${whose} has ${count(inbox.length, "queued message")} that would be lost.`);
      if (permissions.length || forms.length)
        refuse(`${whose} is waiting for an answer.`);
      if (terminals.some((terminal) => terminal.status === "running"))
        refuse(`${whose} has an open terminal that would be closed.`);
      if (info.revert?.files?.length)
        refuse(`${whose} has an undo that also changed files, and OpenCode could not redo those changes afterwards. Run /redo or send a message first.`);
      if (await this.unsettled(info.id, new Set(messages.map((message) => message.id)), signal)) {
        refuse(`${whose} contains a reply or command that never finished, for example after a crash. OpenCode leaves it out of exports, so it would be lost.`);
      }
      const deviceBells = (push?.devices ?? []).flatMap((device) => device.sessions[info.id] ? [{ deviceID: device.id, bell: device.sessions[info.id] }] : []);
      extras[info.id] = {
        ...instructions.length ? { instructions } : {},
        ...push?.sessions[info.id] ? { bell: push.sessions[info.id] } : {},
        ...deviceBells.length ? { deviceBells } : {}
      };
    }
    return extras;
  }
  async unsettled(sessionID, exported, signal) {
    let cursor;
    do {
      const page = await this.client.message.list(cursor ? { sessionID, cursor, limit: PAGE } : { sessionID, limit: PAGE }, { signal });
      for (const message of page.data) {
        if (exported.has(message.id))
          continue;
        if (message.type !== "assistant" || message.content.some((part) => part.type === "tool" || part.text.trim()))
          return true;
      }
      cursor = page.data.length ? page.cursor.next ?? undefined : undefined;
    } while (cursor);
    return false;
  }
  async rehearse(sessions, signal) {
    for (const data of sessions) {
      try {
        await this.client.experimental.session.import({ ...data, location: data.info.location }, { signal });
      } catch (error) {
        if (errorTag(error) === "ConflictError")
          continue;
        signal?.throwIfAborted();
        fail("rehearsal", `The server would not accept the session back, so nothing was changed. ${errorMessage(error)}`);
      }
      fail("source_changed", "The session was deleted while it was being saved, and its latest version was imported again.");
    }
  }
  async unchanged(sessions, signal) {
    const changed = () => fail("source_changed", "The session changed while it was being saved, so nothing was changed. Try again when it is idle.");
    const ids = sessions.map((data) => data.info.id);
    if (canonical([ids[0], ...await this.family(ids[0], signal)]) !== canonical(ids))
      changed();
    for (const data of sessions.toReversed()) {
      if ((await this.client.session.inbox.list({ sessionID: data.info.id }, { signal })).length)
        changed();
      if (snapshot(await this.client.experimental.session.export({ sessionID: data.info.id }, { signal })) !== snapshot(data))
        changed();
    }
    const active = await this.client.session.active({ signal });
    if (ids.some((id) => active[id]))
      changed();
  }
  async until(attempt) {
    let last;
    for (const delay of [0, ...this.delays]) {
      if (delay)
        await new Promise((resolve) => setTimeout(resolve, delay));
      try {
        if (await attempt())
          return;
      } catch (error) {
        if (error instanceof ImportError || answered(error))
          throw error;
        last = error;
      }
    }
    throw last ?? new Error("The server did not confirm the change");
  }
  async read(sessionID) {
    try {
      return await this.client.experimental.session.export({ sessionID }, timeout());
    } catch (error) {
      if (missing(error))
        return;
      throw error;
    }
  }
  async exists(sessionID, signal) {
    try {
      await this.client.session.get({ sessionID }, signal ? { signal } : timeout());
      return true;
    } catch (error) {
      if (missing(error))
        return false;
      throw error;
    }
  }
  async remove(sessions) {
    for (const { info } of sessions) {
      await this.until(async () => {
        if (!await this.exists(info.id))
          return true;
        try {
          await this.client.session.remove({ sessionID: info.id }, timeout());
        } catch (error) {
          if (!missing(error))
            throw error;
        }
        return !await this.exists(info.id);
      });
    }
  }
  async place(data, extras, notes) {
    await this.until(async () => {
      let failure;
      if (!await this.exists(data.info.id)) {
        try {
          await this.client.experimental.session.import({ ...data, location: data.info.location }, timeout());
        } catch (error) {
          failure = error;
        }
      }
      const live = await this.read(data.info.id);
      if (live)
        return holds(live, data) !== undefined || fail("readback", `Session ${data.info.id} was not stored as it was sent`);
      if (failure)
        throw failure;
      return false;
    });
    await this.settle(data, extras, notes, true);
  }
  async settle(data, extras, notes, placed = false) {
    const sessionID = data.info.id;
    const { experimental, session } = this.client;
    const { revert } = data.info;
    if (revert)
      await this.until(async () => {
        const live = await this.read(sessionID);
        if (!live || live.info.revert)
          return true;
        const stale = live.messages.at(-1)?.id === data.messages.at(-1)?.id && live.messages.some((message) => message.id === revert.messageID);
        if (!stale || !placed && canonical(live.messages) === canonical(data.messages))
          return true;
        await session.revert.stage({ sessionID, messageID: revert.messageID, files: false }, timeout());
        return true;
      });
    if (extras?.instructions?.length)
      await this.until(async () => {
        const present = new Set((await experimental.session.instructions.entry.list({ sessionID }, timeout())).map((entry) => entry.key));
        for (const { key, value } of extras.instructions) {
          if (!present.has(key))
            await experimental.session.instructions.entry.put({ sessionID, key, value }, timeout());
        }
        return true;
      });
    try {
      if (extras?.bell)
        await experimental.push.session.set({ sessionID, ...extras.bell }, timeout());
      for (const { deviceID, bell } of extras?.deviceBells ?? [])
        await experimental.push.device.session.set({ deviceID, sessionID, ...bell }, timeout());
    } catch {
      notes.add("The session's phone notification setting could not be restored.");
    }
  }
  async rollBack(edited, originals, extras, notes, backup, cause) {
    try {
      const sessionID = edited.info.id;
      let live;
      await this.until(async () => {
        live = await this.read(sessionID);
        return true;
      });
      const match = live && [originals[0], edited].flatMap((data) => {
        const state = holds(live, data);
        return state ? [{ data, state }] : [];
      }).sort((a, b) => b.data.messages.length - a.data.messages.length)[0];
      if (live && !match)
        fail("conflict", "The session was changed by something else");
      const kept = match?.data === edited && match.state === "continued";
      if (match?.data === edited && !kept)
        await this.remove(originals);
      for (const data of kept ? originals.slice(1) : originals)
        await this.place(data, extras[data.info.id], notes);
      return kept;
    } catch (error) {
      fail("restore", `The edit could not be saved (${errorMessage(cause)}), and restoring the original failed too (${errorMessage(error)}). The original is kept in ${backup.path}. Run /import recover to restore it.`);
    }
  }
}

// src/dialogs.ts
class OwnedDialogs {
  dialog;
  current;
  active;
  constructor(dialog, current) {
    this.dialog = dialog;
    this.current = current;
  }
  run(show, signal) {
    signal.throwIfAborted();
    if (!this.current())
      return Promise.resolve(undefined);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (value, error) => {
        if (settled)
          return;
        settled = true;
        signal.removeEventListener("abort", close);
        if (this.active === owned)
          this.active = undefined;
        if (error !== undefined)
          reject(error);
        else
          resolve(value);
      };
      const close = () => {
        try {
          if (this.active === owned && this.current())
            this.dialog.clear();
        } catch {}
        finish();
      };
      const owned = { close };
      this.active = owned;
      signal.addEventListener("abort", close, { once: true });
      try {
        show().then((value) => finish(value), (error) => finish(undefined, error));
      } catch (error) {
        finish(undefined, error);
      }
    });
  }
  close() {
    this.active?.close();
  }
}

// src/session-view.ts
async function openImportedSession(context, sessionID, signal, current, related = []) {
  const check = () => {
    signal.throwIfAborted();
    if (!current())
      throw new DOMException("Plugin generation changed", "AbortError");
  };
  check();
  for (const id of new Set([sessionID, ...related])) {
    context.data.session.invalidate(id);
    context.data.session.message.invalidate(id);
    context.data.session.pending.invalidate(id);
  }
  await withAbort(Promise.all([
    context.data.session.sync(sessionID),
    context.data.session.message.sync(sessionID),
    context.data.session.pending.sync(sessionID)
  ]), signal);
  check();
  if (!context.ui.tabs.enabled() || !context.ui.tabs.focus(sessionID))
    context.ui.router.navigate({ type: "session", sessionID });
}
function followReplacement(context, sessionID) {
  const { tabs } = context.ui;
  const tab = tabs.enabled() ? tabs.list().findIndex((entry) => entry.sessionID === sessionID) : -1;
  let created = false, changed = Date.now();
  const stops = ["session.deleted", "session.created"].map((type) => context.data.on(type, (event) => {
    changed = Date.now();
    if (event.data.sessionID === sessionID)
      created = type === "session.created";
  }));
  return {
    async settled(limit = 3000, quiet = 150) {
      const started = Date.now();
      while (!(created && Date.now() - changed >= quiet) && Date.now() - started < limit)
        await new Promise((resolve) => setTimeout(resolve, 25));
    },
    restoreTab() {
      if (tab >= 0)
        tabs.move(sessionID, tab);
    },
    stop() {
      for (const stop of stops)
        stop();
    }
  };
}

// src/history.ts
var HISTORY_LIMIT = 50;
var newestFirst = (a, b) => b.importedAt - a.importedAt || (a.operationID < b.operationID ? -1 : a.operationID > b.operationID ? 1 : 0);
function toRecent(pending, now = Date.now()) {
  return {
    operationID: pending.operationID,
    sessionID: pending.sessionID,
    title: pending.title,
    format: pending.format,
    source: pending.source,
    count: pending.count,
    destination: pending.destination,
    importedAt: now,
    ...pending.serverID !== undefined ? { serverID: pending.serverID } : {},
    serverLabel: pending.serverLabel
  };
}
function recentImports(entries) {
  return Object.values(entries).sort(newestFirst);
}
function prune(entries) {
  return Object.fromEntries(recentImports(entries).slice(0, HISTORY_LIMIT).map((entry) => [entry.operationID, entry]));
}
function describeSource(source) {
  if (!source)
    return "source not recorded";
  if (source.kind === "file")
    return source.path;
  if (source.kind === "session")
    return `session ${source.sessionID}`;
  return "pasted transcript";
}
function timeAgo(then, now = Date.now()) {
  const elapsed = Math.max(0, now - then);
  if (elapsed < 60000)
    return "just now";
  if (elapsed < 3600000)
    return `${Math.floor(elapsed / 60000)} min ago`;
  if (elapsed < 86400000)
    return `${Math.floor(elapsed / 3600000)} h ago`;
  return `${Math.floor(elapsed / 86400000)} d ago`;
}

// src/ui.ts
function setup(context, backups = new Backups) {
  const adapter = new OpenCodeAdapter(context.client);
  const editor = new InPlaceEditor(adapter, backups);
  const configured = context.options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (typeof configured !== "number" || !Number.isSafeInteger(configured) || configured < 1)
    fail("options", "maxBytes must be a positive integer");
  const maxBytes = configured;
  const generation = randomUUID();
  const [state, update] = context.storage.memory("ui", { initial: { busy: false, path: "", paste: "", generation: "" } });
  update((draft) => {
    draft.generation = generation;
    draft.busy = false;
  });
  const [pending, save] = context.storage.store("pending-v1", { initial: { entries: {} } });
  const store = {
    list: () => Object.values(pending.entries),
    put: (value) => save((draft) => {
      draft.entries[value.operationID] = value;
    }),
    remove: (operationID) => save((draft) => {
      delete draft.entries[operationID];
    })
  };
  const [historyEntries, saveHistory] = context.storage.store("history-v1", { initial: { entries: {} } });
  const history = {
    list: () => recentImports(historyEntries.entries),
    put: (value) => saveHistory((draft) => {
      draft.entries = prune({ ...draft.entries, [value.operationID]: value });
    }),
    remove: (operationID) => saveHistory((draft) => {
      const entries = { ...draft.entries };
      delete entries[operationID];
      draft.entries = entries;
    })
  };
  let controller;
  let disposed = false;
  const current = () => !disposed && state.generation === generation;
  const dialogs = new OwnedDialogs(context.ui.dialog, () => state.generation === generation);
  function check(signal) {
    signal.throwIfAborted();
    if (!current())
      throw new DOMException("Plugin generation changed", "AbortError");
  }
  async function openSession(sessionID, signal, title = "Imported", related = []) {
    try {
      await openImportedSession(context, sessionID, signal, current, related);
      return true;
    } catch (error) {
      check(signal);
      context.ui.toast.show({ title, message: `Open ${sessionID} using /sessions (${errorMessage(error)})`, sessionID, variant: "success" });
      return false;
    }
  }
  async function saveInPlace(original, edited, signal) {
    const sessionID = original.info.id;
    const { data, notes } = replaceHistory(original, edited.changes, edited.additions, edited.title);
    checkSize(JSON.stringify(data), maxBytes);
    const view = followReplacement(context, sessionID);
    let replaced = [];
    async function reopen() {
      if (replaced.length)
        await view.settled();
      if (!current())
        return false;
      const opened = await openSession(sessionID, AbortSignal.timeout(15000), "Saved", replaced);
      if (opened)
        view.restoreTab();
      return opened;
    }
    try {
      const result = await editor.save({ original, edited: data, signal, onReplace: (sessionIDs) => {
        replaced = sessionIDs;
        if (current())
          context.ui.toast.show({ message: `Saving ${data.messages.length} messages…`, variant: "info" });
      } });
      if (!await reopen())
        return;
      context.ui.toast.show({ title: "Saved", message: result.session.title ?? "Session updated", variant: "success", sessionID });
      const details = replaced.length ? [...notes, ...result.notes] : result.notes;
      if (details.length && !signal.aborted)
        await dialogs.run(() => context.ui.dialog.alert({ title: "Edit details", message: details.join(`

`) }), signal);
    } catch (error) {
      const lost = error instanceof ImportError && error.issues[0]?.code === "restore";
      if (replaced.length && !lost)
        await reopen().catch(() => false);
      if (!lost || !current())
        throw error;
      await dialogs.run(() => context.ui.dialog.alert({ title: "The session needs recovery", message: errorMessage(error) }), new AbortController().signal);
    } finally {
      view.stop();
    }
  }
  async function recoverEdit(entry, signal) {
    const confirmed = await dialogs.run(() => context.ui.dialog.confirm({
      title: `Restore ${entry.title}`,
      message: `An edit of this session on ${entry.serverLabel ?? "the original server"} did not finish. Sessions that are missing from the connected server${adapter.serverLabel ? ` (${adapter.serverLabel})` : ""} are restored from the backup. Existing ones are kept.`,
      label: { confirm: "Restore" }
    }), signal);
    if (!confirmed)
      return;
    const view = followReplacement(context, entry.sessionID);
    try {
      const result = await editor.recover(entry.id, signal);
      if (result.restored)
        await view.settled();
      if (!current())
        return;
      if (!await openSession(entry.sessionID, AbortSignal.timeout(15000), "Recovered", result.sessionIDs))
        return;
      context.ui.toast.show({ title: "Recovered", message: result.restored ? "The original session was restored" : "The session was still in place", variant: "success", sessionID: entry.sessionID });
      if (result.notes.length)
        await dialogs.run(() => context.ui.dialog.alert({ title: "Recovery details", message: result.notes.join(`

`) }), signal);
    } finally {
      view.stop();
    }
  }
  async function pickSession(signal, editing) {
    let cursor;
    while (true) {
      const page = await context.client.session.list({ cursor, limit: 30 }, { signal });
      check(signal);
      const selected = await dialogs.run(() => context.ui.dialog.select({
        title: editing ? "Edit a session" : "Import an existing session",
        options: [
          { title: "Enter session ID…", value: "manual" },
          ...page.data.map((session) => ({ title: session.title ?? session.id, value: session.id, description: session.location.directory })),
          ...page.data.length === 30 && page.cursor.next ? [{ title: "Next page…", value: "next" }] : [],
          ...cursor ? [{ title: "First page…", value: "first" }] : []
        ]
      }), signal);
      if (!selected)
        return;
      signal.throwIfAborted();
      if (selected === "next") {
        cursor = page.cursor.next ?? undefined;
        continue;
      }
      if (selected === "first") {
        cursor = undefined;
        continue;
      }
      if (selected === "manual")
        return dialogs.run(() => context.ui.dialog.prompt({ title: "Source session ID", placeholder: "ses_…" }), signal);
      return selected;
    }
  }
  async function recover(signal) {
    check(signal);
    const entries = store.list();
    const edits = await backups.unfinished();
    check(signal);
    if (!entries.length && !edits.length) {
      context.ui.toast.show({ message: "No unfinished imports or edits", variant: "info" });
      return;
    }
    const operationID = await dialogs.run(() => context.ui.dialog.select({
      title: "Recover an interrupted import or edit",
      options: [
        ...edits.map((edit2) => ({ value: edit2.id, title: edit2.title, description: `Unfinished edit · ${timeAgo(edit2.created)} · ${edit2.serverLabel ?? "Original server"} · ${edit2.sessionID}` })),
        ...entries.map((p) => ({ value: p.operationID, title: p.title, description: `${p.serverLabel ?? "Original server"} · ${p.phase ?? "pending"} · ${p.destination} · ${p.sessionID}` }))
      ],
      actions: [{ bind: "ctrl+d", title: "Forget record", onTrigger: (id) => {
        const edit2 = edits.find((entry2) => entry2.id === id);
        (edit2 ? backups.done(id) : store.remove(id)).then(() => {
          if (!current())
            return;
          dialogs.close();
          context.ui.toast.show({ message: edit2 ? `The backup is kept for now: ${edit2.path}` : "Recovery record removed; session data is retained", variant: "info" });
        }, (error) => {
          if (current())
            context.ui.toast.show({ message: errorMessage(error), variant: "error" });
        });
      } }]
    }), signal);
    if (!operationID)
      return;
    check(signal);
    const unfinished = edits.find((edit2) => edit2.id === operationID);
    if (unfinished) {
      await recoverEdit(unfinished, signal);
      return;
    }
    const entry = entries.find((p) => p.operationID === operationID);
    const session = await adapter.reconcile(entry, signal);
    check(signal);
    if (!session) {
      await dialogs.run(() => context.ui.dialog.alert({ title: "Import not found on this server", message: `Reconnect to ${entry.serverLabel ?? "the original server"}, or forget the record in the recovery picker. Destination: ${entry.destination}` }), signal);
      return;
    }
    const note = await clearPending(store, entry.operationID);
    check(signal);
    try {
      await history.put(toRecent(entry));
    } catch {}
    if (!await openSession(session.id, signal))
      return;
    context.ui.toast.show({ message: `Recovered ${entry.count} messages`, variant: "success", sessionID: session.id });
    if (note)
      await dialogs.run(() => context.ui.dialog.alert({ title: "Recovery details", message: note }), signal);
  }
  async function openRecent(entry, signal) {
    let found = context.data.session.get(entry.sessionID);
    if (!found) {
      try {
        found = await context.client.session.get({ sessionID: entry.sessionID }, { signal });
      } catch (error) {
        if (errorTag(error) !== "SessionNotFoundError")
          throw error;
      }
    }
    if (!found) {
      const origin = entry.serverLabel === undefined ? "" : ` It may have been deleted, or it was imported from ${entry.serverLabel}.`;
      await dialogs.run(() => context.ui.dialog.alert({ title: "Imported session not found", message: `${entry.title} (${entry.sessionID}) is no longer on this server.${origin} Remove the entry with Ctrl+D in /import history.` }), signal);
      return;
    }
    await openSession(entry.sessionID, signal);
  }
  async function pickHistory(signal) {
    while (true) {
      const entries = history.list();
      if (!entries.length) {
        context.ui.toast.show({ message: "No import history", variant: "info" });
        return;
      }
      let again;
      let removed = false;
      const selected = await dialogs.run(() => context.ui.dialog.select({
        title: "Recent imports",
        options: entries.map((entry2) => ({
          value: entry2.operationID,
          title: context.data.session.get(entry2.sessionID)?.title ?? entry2.title,
          description: `${timeAgo(entry2.importedAt)} · ${describeSource(entry2.source)} · ${entry2.count} messages`
        })),
        actions: [
          { bind: "ctrl+r", title: "Import again", onTrigger: (id) => {
            const entry2 = entries.find((e) => e.operationID === id);
            if (entry2?.source?.kind === "file")
              again = { kind: "file", value: entry2.source.path };
            else if (entry2?.source?.kind === "session")
              again = { kind: "session", value: entry2.source.sessionID };
            if (again)
              dialogs.close();
            else
              context.ui.toast.show({ message: entry2?.source?.kind === "paste" ? "Pasted transcripts are not stored, so this import cannot be repeated" : "The source of this import was not recorded", variant: "info" });
          } },
          { bind: "ctrl+d", title: "Remove from history", side: "right", onTrigger: (id) => {
            history.remove(id).then(() => {
              if (!current())
                return;
              removed = true;
              dialogs.close();
            }, (error) => {
              if (current())
                context.ui.toast.show({ message: errorMessage(error), variant: "error" });
            });
          } }
        ]
      }), signal);
      check(signal);
      if (again)
        return again;
      if (removed || !selected)
        return;
      const entry = entries.find((e) => e.operationID === selected);
      if (!entry)
        continue;
      await openRecent(entry, signal);
      return;
    }
  }
  async function decode(text, path, signal) {
    try {
      return parseDocument(text, path);
    } catch (error) {
      if (!(error instanceof ConversationChoice))
        throw error;
      const index = await dialogs.run(() => context.ui.dialog.select({
        title: "ChatGPT · Choose a conversation",
        options: error.titles.map((title, i) => ({ title, value: String(i) }))
      }), signal);
      return index ? parseDocument(text, path, Number(index)) : undefined;
    }
  }
  async function edit(document, initial, signal, inPlace) {
    const preview = review(document);
    const changes = {};
    const removed = inPlace ? "removed" : "excluded";
    const rows = preview.messages.map((row, source) => ({ ...row, source }));
    const label = (row) => row.tool ? `Tool output: ${row.tool}` : row.role === "system" ? "System update" : row.role;
    async function insert(at) {
      const role = await dialogs.run(() => context.ui.dialog.select({
        title: `Add message at #${at + 1}`,
        options: [
          { title: "User", value: "user" },
          { title: "Assistant", value: "assistant" },
          ...document.format === "native" ? [{ title: "System update", value: "system" }] : []
        ]
      }), signal);
      if (role !== "user" && role !== "assistant" && role !== "system")
        return;
      const content = await dialogs.run(() => context.ui.dialog.prompt({ title: `New ${role} message` }), signal);
      if (!content?.trim())
        return;
      const added = { role, content, at: rows.slice(0, at).filter((row) => !row.added).length };
      rows.splice(at, 0, { role, content, added });
    }
    let title = initial ?? preview.title;
    while (true) {
      const additions = rows.flatMap((row) => row.added ? [row.added] : []);
      const changed = Object.keys(changes).length > 0 || additions.length > 0;
      const selected = rows.filter((row) => row.source === undefined || changes[row.source] !== null).length;
      const action = await dialogs.run(() => context.ui.dialog.select({
        title: `Relay · ${title || "Untitled"} · ${selected}/${rows.length} turns`,
        options: [
          ...inPlace ? (selected || !rows.length) && (changed || title !== preview.title) ? [{ title: "Save changes", value: "save", description: "Updates this session. The original is backed up first." }] : [] : !rows.length || selected ? [{
            title: selected < rows.length && document.format === "native" ? "Import as text only" : changed ? "Import with changes" : "Import",
            value: "save",
            description: preview.notice || "The source stays unchanged"
          }] : [],
          { title: inPlace ? "Rename session" : "Rename", value: "rename" },
          { title: "Add message at end", value: "append" },
          ...rows.map((turn2, i2) => ({
            title: `${i2 + 1} · ${label(turn2)}${turn2.added ? " · new" : changes[turn2.source] === null ? ` · ${removed}` : changes[turn2.source] !== undefined ? " · edited" : ""}`,
            value: String(i2),
            description: (turn2.added?.content ?? changes[turn2.source] ?? turn2.content).slice(0, 120).replace(/\s+/g, " ")
          }))
        ]
      }), signal);
      if (!action)
        return;
      if (action === "save")
        return { title, changes, additions };
      if (action === "append") {
        await insert(rows.length);
        continue;
      }
      if (action === "rename") {
        const name = await dialogs.run(() => context.ui.dialog.prompt({ title: "Session title", value: title ?? "" }), signal);
        title = name?.trim() || title;
        continue;
      }
      const i = Number(action), turn = rows[i];
      const choice = await dialogs.run(() => context.ui.dialog.select({
        title: `Turn ${i + 1} · ${label(turn)}`,
        options: [
          { title: turn.tool ? "Edit saved output" : "Edit text", value: "edit" },
          { title: "Add before", value: "before" },
          { title: "Add after", value: "after" },
          ...turn.added ? [{ title: "Remove new message", value: "remove" }] : [
            { title: inPlace ? "Remove from session" : "Exclude", value: "exclude" },
            { title: "Restore original", value: "reset" }
          ]
        ]
      }), signal);
      if (choice === "before" || choice === "after") {
        let at = choice === "before" ? i : i + 1;
        while (rows[at]?.continues)
          at += choice === "before" ? -1 : 1;
        await insert(at);
        continue;
      }
      if (choice === "remove") {
        rows.splice(i, 1);
        continue;
      }
      const source = turn.source;
      if (choice === "exclude")
        changes[source] = null;
      if (choice === "reset")
        delete changes[source];
      if (choice === "edit") {
        const text = await dialogs.run(() => context.ui.dialog.prompt({
          title: turn.tool ? `Edit saved output · ${turn.tool} · #${i + 1}` : `Edit ${turn.role} message · #${i + 1}`,
          value: turn.added?.content ?? changes[source] ?? turn.content
        }), signal);
        if (turn.added) {
          if (text?.trim())
            turn.added.content = text;
        } else if (inPlace && !turn.tool && text !== undefined && !text.trim()) {
          context.ui.toast.show({ message: "Remove the message instead of saving it empty", variant: "info" });
        } else if (text === turn.content)
          delete changes[source];
        else if (text !== undefined)
          changes[source] = text;
      }
    }
  }
  async function collect(command, signal, editing) {
    let request = command;
    let kind = request.kind;
    if (kind === "pick") {
      const unfinished = store.list().length > 0 || (await backups.unfinished()).length > 0;
      check(signal);
      const choice = await dialogs.run(() => context.ui.dialog.select({
        title: editing ? "Edit a session, or a transcript to import" : "Import conversation",
        options: [
          ...editing ? [{ title: "Existing session", value: "session", description: "Edit it in place on the connected server" }] : [],
          { title: "Local transcript/session file", value: "file", description: "JSON, JSONL or structured Markdown on this machine" },
          { title: "Paste a transcript", value: "paste", description: "Multiline JSON or Markdown" },
          ...editing ? [] : [{ title: "Existing session", value: "session", description: "Import it again as a separate session" }],
          ...history.list().length ? [{ title: "Recent imports", value: "history", description: "Reopen or repeat previous imports" }] : [],
          ...unfinished ? [{ title: "Recover interrupted import or edit", value: "recover" }] : []
        ]
      }), signal);
      if (!choice)
        return;
      kind = choice;
    }
    check(signal);
    if (kind === "recover") {
      await recover(signal);
      return;
    }
    const repeated = kind === "history";
    if (repeated) {
      const again = await pickHistory(signal);
      if (!again)
        return;
      request = again;
      kind = again.kind;
    }
    if (kind === "session") {
      const sessionID = request.kind === "session" ? request.value : await pickSession(signal, editing);
      if (!sessionID)
        return;
      const sourceSessionID = sessionID.trim();
      const data = await adapter.export(sourceSessionID, signal);
      checkSize(JSON.stringify(data), maxBytes);
      return { document: { format: "native", data }, origin: { kind: "session", sessionID: sourceSessionID }, repeated };
    }
    if (kind === "paste") {
      const text = await dialogs.run(() => context.ui.dialog.prompt({
        title: "Paste JSON or Markdown",
        description: "Paste JSON, JSONL or structured Markdown, including newlines. Escape cancels.",
        value: state.paste
      }), signal);
      if (text === undefined)
        return;
      check(signal);
      checkSize(text, maxBytes);
      update((draft) => {
        draft.paste = text;
      });
      const document2 = await decode(text, "", signal);
      if (document2)
        return { document: document2, origin: { kind: "paste" } };
      return;
    }
    const path = request.kind === "file" ? request.value : await dialogs.run(() => context.ui.dialog.prompt({ title: "Local transcript file", value: state.path, placeholder: "C:\\…\\conversation.transcript.json" }), signal);
    if (!path)
      return;
    check(signal);
    update((draft) => {
      draft.path = path;
    });
    const source = await readSource(path, { maxBytes, signal });
    const document = await decode(source.text, source.path, signal);
    if (document)
      return { document, fallbackTitle: basename(source.path, extname(source.path)).replace(/\.transcript$/, ""), origin: { kind: "file", path: source.path } };
  }
  async function run(raw, editing = false) {
    if (!current() || state.busy)
      return;
    update((draft) => {
      draft.busy = true;
    });
    controller = new AbortController;
    const signal = controller.signal;
    let saving = false;
    try {
      const command = parseArguments(raw);
      const route = context.ui.router.current();
      const fallbackLocation = { ...context.location ?? context.data.location.default() };
      const selectedModel = context.ui.model.current();
      const selected = selectedModel ? { ...selectedModel } : undefined;
      const active = route.type === "session" ? context.data.session.get(route.sessionID) ?? await context.client.session.get({ sessionID: route.sessionID }, { signal }) : undefined;
      const location = { ...active?.location ?? fallbackLocation };
      const selection = {
        agent: active?.agent ?? (typeof context.options.defaultAgent === "string" ? context.options.defaultAgent : undefined),
        model: selected ? { providerID: selected.providerID, id: selected.modelID, ...selected.variant ? { variant: selected.variant } : {} } : active?.model
      };
      await adapter.checkVersion(signal);
      check(signal);
      if (command.kind === "recover") {
        await recover(signal);
        return;
      }
      const source = await collect(editing && command.kind === "pick" && route.type === "session" ? { kind: "session", value: route.sessionID } : command, signal, editing);
      if (!source)
        return;
      if (editing && source.origin.kind === "session" && !source.repeated && source.document.format === "native") {
        saving = true;
        await editor.check(source.document.data, signal);
        check(signal);
        const edited = await edit(source.document, command.title, signal, true);
        if (!edited)
          return;
        check(signal);
        await saveInPlace(source.document.data, edited, signal);
        return;
      }
      if (editing || !["transcript", "markdown", "native"].includes(source.document.format)) {
        const edited = await edit(source.document, command.title, signal, false);
        if (!edited)
          return;
        if (Object.keys(edited.changes).length || edited.additions.length)
          source.document = editedCopy(source.document, edited.changes, edited.additions);
        command.title = edited.title;
      }
      check(signal);
      const destination = await adapter.destination(location, selection, signal);
      check(signal);
      context.ui.toast.show({ message: `Importing ${source.document.data.messages.length} messages…`, variant: "info" });
      const result = await importDocument({ ...source, destination, adapter, store, title: command.title, signal, maxBytes, source: source.origin });
      try {
        await history.put(toRecent(result.prepared.pending));
      } catch {
        result.prepared.notes.push("The import succeeded, but it could not be added to the recent-import history.");
      }
      if (!current())
        return;
      if (signal.aborted) {
        context.ui.toast.show({ title: "Imported", message: `Completed before cancellation; open ${result.session.id} using /sessions`, sessionID: result.session.id, variant: "success" });
        return;
      }
      if (!await openSession(result.session.id, signal))
        return;
      update((draft) => {
        draft.paste = "";
      });
      context.ui.toast.show({ title: "Imported", message: `${result.prepared.pending.count} messages`, variant: "success", sessionID: result.session.id });
      if (result.prepared.notes.length)
        await dialogs.run(() => context.ui.dialog.alert({ title: "Import details", message: result.prepared.notes.join(`

`) }), signal);
    } catch (error) {
      if (current()) {
        const aborted = signal.aborted;
        context.ui.toast.show(saving ? { title: aborted ? "Edit cancelled" : "The edit was not saved", message: aborted ? "The session was not changed." : errorMessage(error), variant: aborted ? "info" : "error", duration: 12000 } : { title: aborted ? "Import cancelled" : "Import failed", message: aborted ? "Use /import recover if the request reached the server." : errorMessage(error), variant: aborted ? "info" : "error", duration: 8000 });
      }
    } finally {
      if (state.generation === generation)
        update((draft) => {
          draft.busy = false;
        });
      controller = undefined;
    }
  }
  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      { id: "opencode-import.import", title: "Import conversation", group: "Import", palette: true, slash: { name: "import", arguments: true }, run: (raw) => run(raw) },
      { id: "opencode-import.cancel", title: "Cancel import or edit", group: "Import", palette: true, slash: { name: "import-cancel" }, enabled: () => state.busy, run: () => {
        controller?.abort();
      } },
      { id: "opencode-import.edit", title: "Relay: Edit session", group: "Import", palette: true, slash: { name: "import-edit", arguments: true }, run: (raw) => run(raw, true) }
    ]
  }));
  backups.unfinished().then((edits) => {
    const edit2 = edits.find((entry) => Date.now() - entry.created > 60000);
    if (edit2 && current())
      context.ui.toast.show({ title: "An edit did not finish", message: `Run /import recover to check ${edit2.title}.`, variant: "warning", duration: 12000 });
  }, () => {});
  return () => {
    dialogs.close();
    disposed = true;
    controller?.abort();
    if (state.generation === generation)
      update((draft) => {
        draft.busy = false;
      });
  };
}

// src/tui.ts
var tui_default = Plugin.define({ id: "opencode-import", setup: (context) => setup(context) });
export {
  tui_default as default
};

//# debugId=3729599EEE57251F64756E2164756E21
