#!/usr/bin/env node
import {
  readSource
} from "./chunk-ebsg2dq4.js";
import {
  ImportError,
  errorMessage,
  fail,
  parseDocument
} from "./chunk-5eqe3x1r.js";

// src/validate-cli.ts
async function main(args) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`Usage: opencode-import validate <file.json|file.jsonl|file.md> [--json]
Validates a single supported conversation offline.`);
    return 0;
  }
  const json = args.includes("--json");
  try {
    const positional = args.filter((arg) => arg !== "--json");
    if (positional.length !== 2 || positional[0] !== "validate")
      fail("arguments", "Usage: opencode-import validate <file> [--json]", "$", 2);
    const source = await readSource(positional[1]);
    const document = parseDocument(source.text, source.path);
    const title = document.format === "native" ? document.data.info.title : document.data.title;
    const result = { valid: true, format: document.format, title, messageCount: document.data.messages.length, errors: [] };
    console.log(json ? JSON.stringify(result) : `Valid ${result.format}: ${title ?? "Untitled"} (${result.messageCount} messages)`);
    return 0;
  } catch (error) {
    const issues = error instanceof ImportError ? error.issues : [{ code: "unexpected", path: "$", message: errorMessage(error) }];
    const result = { valid: false, errors: issues };
    if (json)
      console.log(JSON.stringify(result));
    else
      console.error(issues.map((i) => `${i.path}: ${i.message}`).join(`
`));
    return error instanceof ImportError ? error.exitCode : 2;
  }
}
process.exitCode = await main(process.argv.slice(2));
export {
  main
};

//# debugId=00DA8374904F61D364756E2164756E21
