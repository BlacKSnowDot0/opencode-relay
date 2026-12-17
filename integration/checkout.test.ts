import { expect, test } from "bun:test"
import { editedCopy, parseDocument } from "../src"
import { OpenCodeAdapter } from "../src/opencode-adapter"
import { prepareImport } from "../src/transfer"
import { startServer } from "./server"

test("walkthrough: edit only the timer length and continue the saved copy", async () => {
  const file = Bun.file("examples/focus.md")
  const markdown = await file.text()
  const source = parseDocument(markdown)
  expect(source.format).toBe("markdown")
  const copy = editedCopy(source, { 2: "Set the timer to 25 minutes." })
  const server = await startServer()
  try {
    const adapter = new OpenCodeAdapter(server.client)
    await adapter.checkVersion()
    const target = await adapter.destination({ directory: server.project }, {})
    const { id: sessionID } = await adapter.commit(prepareImport(copy, target))
    const turns = await server.client.session.context({ sessionID })
    expect(turns).toHaveLength(3)
    expect(turns[2]).toMatchObject({ type: "user", text: "Set the timer to 25 minutes." })
    expect(server.requests).toHaveLength(0)
    const text = "Add a pause button."
    await server.client.session.prompt({ sessionID, text })
    await server.client.experimental.session.wait({ sessionID }, { signal: AbortSignal.timeout(30000) })
    const request = JSON.stringify(server.requests.find(r => JSON.stringify(r).includes(text)))
    expect(request).toContain("Build a timer app called Focus.")
    expect(request).toContain("25 minutes")
    expect(request).not.toContain("60 minutes")
    expect(await file.text()).toBe(markdown)
    expect(markdown).toContain("60 minutes")
  } finally {
    await server.stop()
    await server.remove()
  }
})

test("demo: only the revised checkout history reaches the next prompt", async () => {
  const input = await Bun.file("examples/checkout.jsonl").text()
  const source = parseDocument(input, "checkout.jsonl")
  expect(source.format).toBe("claude-code")
  const revised = "Keep retries. Reuse one idempotency key per order."
  const copy = editedCopy(source, { 2: revised, 4: null })
  const server = await startServer()
  try {
    const adapter = new OpenCodeAdapter(server.client)
    await adapter.checkVersion()
    const target = await adapter.destination({ directory: server.project }, {})
    const { id: sessionID } = await adapter.commit(prepareImport(copy, target))
    expect(await server.client.session.context({ sessionID })).toHaveLength(4)
    expect(server.requests).toHaveLength(0)
    const text = "Write the regression test first."
    await server.client.session.prompt({ sessionID, text })
    await server.client.experimental.session.wait({ sessionID }, { signal: AbortSignal.timeout(30000) })
    const request = JSON.stringify(server.requests.find(r => JSON.stringify(r).includes(text)))
    expect(request).toContain(revised)
    expect(request).toContain("checkout.ts")
    expect(request).not.toContain("disable retries")
    expect(request).not.toContain("settings tab")
    expect(await Bun.file("examples/checkout.jsonl").text()).toBe(input)
  } finally {
    await server.stop()
    await server.remove()
  }
})
