import {
  Backups,
  OpenCodeAdapter,
  fingerprint,
  parseArguments,
  prepareImport,
  replaceHistory
} from "./chunk-a7t2mywp.js";
import {
  editedCopy,
  review
} from "./chunk-bbsgsyjp.js";
import {
  DEFAULT_MAX_BYTES,
  checkSize
} from "./chunk-ebsg2dq4.js";
import {
  ConversationChoice,
  errorMessage,
  parseDocument
} from "./chunk-5eqe3x1r.js";

// src/server.ts
import { Plugin } from "@opencode/plugin";
import { Rpc } from "@opencode/plugin/rpc";
import { basename, extname } from "node:path";
var object = { type: "object" };
var string = { type: "string" };
var source = { text: string, path: string, choice: { type: "integer", minimum: 0 } };
var rpc = Rpc.define({
  id: "opencode-import",
  methods: {
    args: { input: { ...object, properties: { raw: string }, required: ["raw"] }, output: object },
    digest: { input: { ...object, required: ["value"] }, output: object },
    inspect: { input: { ...object, properties: source, required: ["text"] }, output: object },
    prepare: {
      input: {
        ...object,
        properties: { ...source, changes: object, additions: { type: "array", items: object }, title: string, registry: object, selection: object },
        required: ["text", "registry", "selection"]
      },
      output: object
    },
    replace: { input: { ...object, properties: { text: string, changes: object, additions: { type: "array", items: object }, title: string }, required: ["text"] }, output: object },
    "backup-write": {
      input: {
        ...object,
        properties: { sessions: { type: "array", items: object, minItems: 1 }, serverID: string, serverLabel: string, extras: object },
        required: ["sessions", "serverID"]
      },
      output: object
    },
    "backup-list": { input: object, output: object },
    "backup-read": { input: { ...object, properties: { id: string }, required: ["id"] }, output: object },
    "backup-done": { input: { ...object, properties: { id: string }, required: ["id"] }, output: object }
  },
  events: {}
});
async function result(run) {
  try {
    return { value: JSON.parse(JSON.stringify(await run())) };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}
var server_default = Plugin.define({
  id: "opencode-import",
  async setup(ctx) {
    const limit = ctx.options.maxBytes ?? DEFAULT_MAX_BYTES;
    function read(input) {
      const { text, path, choice } = input;
      if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1)
        throw new Error("Invalid maxBytes");
      checkSize(text, limit);
      return parseDocument(text, path, choice);
    }
    const backups = new Backups;
    const backupID = (input) => input.id;
    await ctx.rpc.register(rpc, {
      args: async (input) => result(() => parseArguments(input.raw)),
      digest: async (input) => result(() => ({ hash: fingerprint(input.value) })),
      inspect: async (input) => result(() => {
        try {
          return review(read(input));
        } catch (error) {
          if (error instanceof ConversationChoice)
            return { titles: error.titles };
          throw error;
        }
      }),
      prepare: async (input) => result(() => {
        if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1)
          throw new Error("Invalid maxBytes");
        const { changes, additions, path, title, registry, selection } = input;
        const original = read(input);
        const document = changes || additions ? editedCopy(original, changes ?? {}, additions) : original;
        const destination = OpenCodeAdapter.select(registry, selection);
        const fallbackTitle = path ? basename(path, extname(path)).replace(/\.transcript$/, "") : undefined;
        const prepared = prepareImport(document, destination, { title, fallbackTitle });
        checkSize(JSON.stringify(prepared.data), limit);
        prepared.pending.format = document.format;
        return prepared;
      }),
      replace: async (input) => result(() => {
        const document = read(input);
        if (document.format !== "native")
          throw new Error("Only an OpenCode session can be edited in place");
        const { changes, additions, title } = input;
        const replacement = replaceHistory(document.data, changes, additions, title);
        checkSize(JSON.stringify(replacement.data), limit);
        return replacement;
      }),
      "backup-write": async (input) => result(() => backups.write(input)),
      "backup-list": async () => result(async () => ({ backups: await backups.list() })),
      "backup-read": async (input) => result(async () => {
        const { sessions, extras } = await backups.read(backupID(input));
        return { sessions, extras };
      }),
      "backup-done": async (input) => result(async () => {
        await backups.done(backupID(input));
        return {};
      })
    });
  }
});
export {
  server_default as default
};

//# debugId=057DE6EF792622BB64756E2164756E21
