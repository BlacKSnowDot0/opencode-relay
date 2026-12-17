import {
  errorMessage,
  ConversationChoice2,
  parseDocument2
} from "./chunk-55f1z0qn.js";
import {
  parseArguments,
  fingerprint,
  prepareImport,
  OpenCodeAdapter
} from "./chunk-8e3vk97q.js";
import {
  DEFAULT_MAX_BYTES,
  checkSize
} from "./chunk-k4m4ahss.js";
import {
  review2,
  editedCopy2
} from "./chunk-6kjnxj29.js";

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
    }
  },
  events: {}
});
function result(run) {
  try {
    return { value: JSON.parse(JSON.stringify(run())) };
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
      return parseDocument2(text, path, choice);
    }
    await ctx.rpc.register(rpc, {
      args: async (input) => result(() => parseArguments(input.raw)),
      digest: async (input) => result(() => ({ hash: fingerprint(input.value) })),
      inspect: async (input) => result(() => {
        try {
          return review2(read(input));
        } catch (error) {
          if (error instanceof ConversationChoice2)
            return { titles: error.titles };
          throw error;
        }
      }),
      prepare: async (input) => result(() => {
        if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1)
          throw new Error("Invalid maxBytes");
        const { changes, additions, path, title, registry, selection } = input;
        const original = read(input);
        const document = changes || additions ? editedCopy2(original, changes ?? {}, additions) : original;
        const destination = OpenCodeAdapter.select(registry, selection);
        const fallbackTitle = path ? basename(path, extname(path)).replace(/\.transcript$/, "") : undefined;
        const prepared = prepareImport(document, destination, { title, fallbackTitle });
        checkSize(JSON.stringify(prepared.data), limit);
        prepared.pending.format = document.format;
        return prepared;
      })
    });
  }
});
export {
  server_default as default
};

//# debugId=490492EAB78EC20464756E2164756E21
