import { expect, test } from "bun:test"
import { join } from "node:path"
import { editedCopy, parseDocument, review } from "../src"
import { Backups } from "../src/backup"
import { InPlaceEditor } from "../src/in-place"
import { replaceHistory } from "../src/replace"
import { OpenCodeAdapter } from "../src/opencode-adapter"
import { prepareImport } from "../src/transfer"
import { startServer } from "./server"

test("edit a saved system update and insert a turn before continuing", async () => {
  const server = await startServer()
  try {
    const adapter = new OpenCodeAdapter(server.client)
    await adapter.checkVersion()
    const target = await adapter.destination({ directory: server.project }, {})
    const doc = parseDocument(await Bun.file("examples/pricing.json").text())
    const source = editedCopy(doc, {}, [{ at: 8, role: "system", content: "Prior project update" }])
    const original = await adapter.commit(prepareImport(source, target))
    const exported = await adapter.export(original.id)
    expect(review({ format: "native", data: exported }).messages[8]).toMatchObject({ role: "system", content: "Prior project update" })
    const { data: edited } = replaceHistory(exported, { 8: "Corrected project update" }, [
      { at: 9, role: "user", content: "Add currency labels." },
      { at: 9, role: "assistant", content: "I will include USD." },
    ])
    const editor = new InPlaceEditor(adapter, new Backups(join(server.directory, "backups")))
    const { session: { id: sessionID } } = await editor.save({ original: exported, edited })
    expect(sessionID).toBe(original.id)
    const saved = await adapter.export(sessionID)
    expect(saved.messages.slice(8, 12).map(m => m.type)).toEqual(["system", "user", "assistant", "user"])
    const text = "Summarize the updates."
    await server.client.session.prompt({ sessionID, text })
    await server.client.experimental.session.wait({ sessionID }, { signal: AbortSignal.timeout(30000) })
    const request = JSON.stringify(server.requests.find(r => JSON.stringify(r).includes(text))?.messages)
    expect(request).toContain("Corrected project update")
    expect(request).not.toContain("Prior project update")
    expect(request).toContain("Add currency labels.")
    expect(request).toContain("I will include USD.")
    expect(request).toContain("Add a Spanish version.")
  } finally {
    await server.stop()
    await server.remove()
  }
})
