import { writeFile } from "node:fs/promises"
import type { ExperimentalSessionImportInput } from "@opencode/client"
import { startServer } from "./server"

const server = await startServer()
try {
  const { client } = server
  const info = await client.server.info()
  const version = info.version.replace(/^v/, "")
  console.log("Server", info)
  console.log("Location", await client.location.get({ location: { directory: server.project } }))
  console.log("Agents", await client.agent.list({ location: { directory: server.project } }))
  console.log("Models", await client.model.default({ location: { directory: server.project } }))
  console.log("Agent plugins", JSON.stringify((await client.plugin.list({ location: { directory: server.project } })).data.filter(p => p.id?.includes("agent")), null, 2))
  console.log("Agents after activation", await client.agent.list({ location: { directory: server.project } }))
  const spec = await fetch(`${server.url}/openapi.json`, { headers: server.headers }).then(r => r.json()) as any
  const used: Record<string, unknown> = {}
  function visit(value: any) {
    if (!value || typeof value !== "object") return
    if (typeof value.$ref === "string") {
      const name = value.$ref.replace("#/components/schemas/", "")
      if (!(name in used)) { used[name] = spec.components.schemas[name]; visit(used[name]) }
    }
    for (const child of Object.values(value)) visit(child)
  }
  visit({ $ref: "#/components/schemas/SessionTransfer.Data" })
  await writeFile("schemas/native-v2.schema.json", JSON.stringify({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $comment: `Generated from the OpenCode ${version} server /openapi.json by integration/probe.ts`,
    $ref: "#/components/schemas/SessionTransfer.Data", components: { schemas: used },
  }, null, 2) + "\n")
  const seed = await client.session.create({ location: { directory: server.project }, title: "Fixture" })
  console.log("Seed", seed)
  const data = {
    info: { ...seed, id: `ses_${crypto.randomUUID().replaceAll("-", "")}`, title: "Imported fixture" },
    messages: [
      { id: `msg_${crypto.randomUUID()}`, type: "user" as const, time: { created: Date.now() }, text: "Hello fixture" },
      { id: `msg_${crypto.randomUUID()}`, type: "assistant" as const, time: { created: Date.now(), completed: Date.now() }, agent: "build", model: { providerID: "fixture", id: "echo" }, content: [{ type: "text" as const, text: "Fixture reply" }], finish: "stop" as const },
    ],
    location: { directory: server.project },
  }
  // OpenCode 2.4.1: `client.experimental.session.*` replaces the deprecated `client.session.import/export` aliases.
  const transfer = client.experimental.session
  const imported = await transfer.import(data as unknown as ExperimentalSessionImportInput)
  console.log("Imported", imported)
  console.log("Exported", JSON.stringify(await transfer.export({ sessionID: imported.id }), null, 2))
  console.log("Context", await client.session.context({ sessionID: imported.id }))
  console.log("Active", await client.session.active())
  try { await transfer.import(data as unknown as ExperimentalSessionImportInput); console.log("DUPLICATE ACCEPTED") } catch (error) { console.log("Duplicate rejected", error) }
} finally { await server.stop(); await server.remove() }
