import { expect, test } from "bun:test"
import { OpenCodeAdapter } from "../src/opencode-adapter"
import { editedCopy, parseDocument, review } from "../src"
import { prepareImport } from "../src/transfer"
import { startServer } from "./server"

test("edit rows 9 and 10, then continue with all twenty later messages and the labeled result", async () => {
  const server = await startServer()
  try {
    const adapter = new OpenCodeAdapter(server.client)
    await adapter.checkVersion()
    const target = await adapter.destination({ directory: server.project }, {})
    const file = parseDocument(await Bun.file("examples/pricing.json").text())
    const original = await adapter.commit(prepareImport(file, target))
    const snapshot = await adapter.export(original.id)
    const source = { format: "native" as const, data: snapshot }
    const before = review(source).messages
    expect(before).toHaveLength(30)
    expect(before[9]).toMatchObject({ role: "tool", tool: "read", content: "Pro: $19 / month" })
    const edited = editedCopy(source, { 8: "Use the launch price.", 9: "Pro: $29 / month" })
    const { id: sessionID } = await adapter.commit(prepareImport(edited, target))
    expect(sessionID).not.toBe(original.id)
    const saved = await adapter.export(sessionID)
    const after = review({ format: "native", data: saved }).messages
    expect(after).toHaveLength(30)
    expect(after.slice(10)).toEqual(before.slice(10))
    expect(after.slice(0, 8)).toEqual(before.slice(0, 8))
    expect(saved.messages[9]).toMatchObject({ type: "assistant", content: [{
      type: "tool", id: "call_pricing", name: "read", state: { status: "completed", input: { filePath: "pricing.md" } },
    }] })
    expect(after[9]?.content).toContain("edited historical output")
    expect(review({ format: "native", data: await adapter.export(original.id) }).messages).toEqual(before)
    expect(server.requests).toHaveLength(0)
    const text = "Summarize the pricing page."
    await server.client.session.prompt({ sessionID, text })
    await server.client.experimental.session.wait({ sessionID }, { signal: AbortSignal.timeout(30000) })
    const request = server.requests.find(r => JSON.stringify(r).includes(text))
    const serialized = JSON.stringify(request?.messages)
    expect(serialized).toContain("Use the launch price.")
    expect(serialized).toContain("Pro: $29 / month")
    expect(serialized).toContain("edited historical output")
    expect(serialized).toContain("Add a Spanish version.")
    expect(serialized).not.toContain("Pro: $19")
    expect(serialized).not.toContain("Use the beta price.")
  } finally {
    await server.stop()
    await server.remove()
  }
})
