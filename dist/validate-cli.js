#!/usr/bin/env node
import {
  ImportError2,
  fail,
  errorMessage,
  parseDocument2
} from "./chunk-55f1z0qn.js";
import {
  readSource
} from "./chunk-k4m4ahss.js";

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
    const document = parseDocument2(source.text, source.path);
    const title = document.format === "native" ? document.data.info.title : document.data.title;
    const result = { valid: true, format: document.format, title, messageCount: document.data.messages.length, errors: [] };
    console.log(json ? JSON.stringify(result) : `Valid ${result.format}: ${title ?? "Untitled"} (${result.messageCount} messages)`);
    return 0;
  } catch (error) {
    const issues = error instanceof ImportError2 ? error.issues : [{ code: "unexpected", path: "$", message: errorMessage(error) }];
    const result = { valid: false, errors: issues };
    if (json)
      console.log(JSON.stringify(result));
    else
      console.error(issues.map((i) => `${i.path}: ${i.message}`).join(`
`));
    return error instanceof ImportError2 ? error.exitCode : 2;
  }
}
process.exitCode = await main(process.argv.slice(2));
export {
  main
};

//# debugId=63AD711BE8163DB264756E2164756E21
