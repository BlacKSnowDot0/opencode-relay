import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

async function cli(...args: string[]) {
  const child = Bun.spawn([process.execPath, "src/validate-cli.ts", ...args], { stdout: "pipe", stderr: "pipe" })
  const stdout = await new Response(child.stdout).text()
  const stderr = await new Response(child.stderr).text()
  return { code: await child.exited, stdout, stderr }
}
test("agent validator reads packaged examples offline", async () => {
  for (const file of ["conversation.transcript.json", "agent-handoff.transcript.json", "conversation.md"]) {
    const result = await cli("validate", join("examples", file), "--json")
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout).valid).toBe(true)
    expect(result.stderr).toBe("")
  }
})
test("CLI separates usage/file errors from validation errors", async () => {
  expect((await cli("validate", "nonexistent.json", "--json")).code).toBe(2)
  expect((await cli("validate", "package.json", "--json")).code).toBe(1)
  const invalid = await cli("validate", "--json")
  expect(invalid.code).toBe(2)
  expect(JSON.parse(invalid.stdout).errors[0].code).toBe("arguments")
})
test("a ChatGPT archive with several conversations is a format error, not an invocation error", async () => {
  const directory = await mkdtemp(join(tmpdir(), "import-cli-"))
  try {
    const chat = { title: "One", current_node: "a", mapping: { a: { parent: null } } }
    await Bun.write(join(directory, "conversations.json"), JSON.stringify([chat, chat]))
    const result = await cli("validate", join(directory, "conversations.json"), "--json")
    expect(JSON.parse(result.stdout).errors[0]).toMatchObject({ code: "conversation_choice", path: "$" })
    expect(result.code).toBe(1)
  } finally { await rm(directory, { recursive: true, force: true }) }
})
