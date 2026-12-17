import { expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { startServer } from "./server"
import { OpenCodeAdapter } from "../src/opencode-adapter"
import { prepareImport, fingerprint } from "../src/transfer"
import { nativeFixture, transcript } from "../test/fixtures"

test("V2.x import, continuation, native normalization, conflicts, rollback, and restart", async () => {
  let server = await startServer()
  try {
    const adapter = new OpenCodeAdapter(server.client)
    await adapter.checkVersion()
    const destination = await adapter.destination({ directory: server.project }, {})
    // OpenCode 2.4.1 fills a location's registries asynchronously after boot.
    // This server has just started: the configured model must win over the
    // built-in defaults that are published first.
    expect(destination.model).toEqual({ providerID: "fixture", id: "echo" })
    const prepared = prepareImport({ format: "transcript", data: transcript }, destination)
    const imported = await adapter.commit(prepared)
    expect(imported.id).toBe(prepared.pending.sessionID)
    expect(await server.client.session.active()).toEqual({})
    expect(server.requests).toHaveLength(0)
    expect(await server.client.session.context({ sessionID: imported.id })).toEqual(prepared.data.messages)
    expect((await adapter.commit(prepared)).id).toBe(imported.id)
    await expect(server.client.experimental.session.import(prepared.data)).rejects.toMatchObject({ _tag: "ConflictError" })

    await server.client.session.prompt({ sessionID: imported.id, text: "Continue the imported conversation." })
    await server.client.experimental.session.wait({ sessionID: imported.id }, { signal: AbortSignal.timeout(30_000) })
    expect(server.requests.length).toBeGreaterThan(0)
    const request = server.requests.find(r => JSON.stringify(r).includes("Continue the imported conversation."))!
    expect(request).toBeDefined()
    const messages = request.messages as Array<{ role: string; content: unknown }>
    expect(messages.some(m => m.role === "user" && JSON.stringify(m.content).includes("exact text"))).toBe(true)
    expect(messages.some(m => m.role === "assistant" && JSON.stringify(m.content).includes("Reply ✓"))).toBe(true)

    // /undo boundary: imported IDs must sort before server-minted IDs (the TUI
    // slices rows by string comparison), and committing the revert must keep
    // the imported history instead of deleting from the first message.
    const continued = await server.client.session.context({ sessionID: imported.id })
    const liveUser = [...continued].reverse().find(m => m.type === "user")!
    expect(prepared.data.messages.every(m => m.id < liveUser.id)).toBe(true)
    await server.client.session.revert.stage({ sessionID: imported.id, messageID: liveUser.id })
    await server.client.session.prompt({ sessionID: imported.id, text: "Replacement after undo." })
    await server.client.experimental.session.wait({ sessionID: imported.id }, { signal: AbortSignal.timeout(30_000) })
    const afterUndo = await server.client.session.context({ sessionID: imported.id })
    expect(afterUndo.slice(0, prepared.data.messages.length).map(m => m.id)).toEqual(prepared.data.messages.map(m => m.id))

    const source = nativeFixture()
    const partial = source.messages[1]!
    if (partial.type !== "assistant") throw new Error()
    delete partial.time.completed
    partial.content.push({ type: "tool", id: "call_unfinished", name: "shell", time: { created: 1002 }, state: { status: "running", input: { command: "should-never-run" }, metadata: {} } })
    source.messages.push({ id: "msg_partial", type: "compaction", status: "running", reason: "manual", time: { created: 1007 }, summary: "partial" })
    const native = prepareImport({ format: "native", data: source }, destination)
    const requestsBeforeNative = server.requests.length
    const copied = await adapter.commit(native)
    expect(server.requests).toHaveLength(requestsBeforeNative)
    expect(copied.location.directory).toBe(destination.location.directory)
    expect(copied.agent).toBe("build")
    expect(copied.model).toMatchObject(destination.model)
    const nativeContext = await server.client.session.context({ sessionID: copied.id })
    expect(JSON.stringify(nativeContext)).toContain("We inspected the file.")
    const copiedAssistant = (await server.client.experimental.session.export({ sessionID: copied.id })).messages.find(m => m.type === "assistant")!
    expect(copiedAssistant.type === "assistant" && copiedAssistant.model).toMatchObject(destination.model)
    expect(fingerprint((await server.client.experimental.session.export({ sessionID: copied.id })).messages)).toBe(native.pending.historyFingerprint)
    expect(await server.client.session.active()).toEqual({})
    await server.client.session.prompt({ sessionID: copied.id, text: "Continue after the imported checkpoint." })
    await server.client.experimental.session.wait({ sessionID: copied.id }, { signal: AbortSignal.timeout(30_000) })
    const checkpointRequest = server.requests.find(r => JSON.stringify(r).includes("Continue after the imported checkpoint."))
    expect(JSON.stringify(checkpointRequest)).toContain("We inspected the file.")
    expect(JSON.stringify(checkpointRequest)).toContain("User asked to inspect note.txt.")

    // Rollback: collide a globally unique message ID while using a fresh session ID.
    const conflict = prepareImport({ format: "transcript", data: transcript }, destination)
    conflict.data.messages[0]!.id = prepared.data.messages[0]!.id
    await expect(server.client.experimental.session.import(conflict.data)).rejects.toBeDefined()
    await expect(server.client.session.get({ sessionID: conflict.data.info.id })).rejects.toMatchObject({ _tag: "SessionNotFoundError" })

    // Export from one project and import into another; imported selection history is inert.
    const other = join(server.directory, "other-project")
    await mkdir(other)
    const target = await adapter.destination({ directory: other }, {})
    const clone = prepareImport({ format: "native", data: await adapter.export(copied.id) }, target)
    const movedCopy = await adapter.commit(clone)
    expect(movedCopy.location.directory).toBe(other)
    expect((await server.client.session.get({ sessionID: copied.id })).location.directory).toBe(destination.location.directory)

    const directory = server.directory
    // Native records without a compaction exercise tool-result continuation.
    const toolSource = nativeFixture()
    toolSource.messages = toolSource.messages.slice(0, 2)
    const toolCopy = await adapter.commit(prepareImport({ format: "native", data: toolSource }, destination))
    await server.client.session.prompt({ sessionID: toolCopy.id, text: "Explain the imported tool result." })
    await server.client.experimental.session.wait({ sessionID: toolCopy.id }, { signal: AbortSignal.timeout(30_000) })
    const toolRequest = server.requests.find(r => JSON.stringify(r).includes("Explain the imported tool result."))
    expect(JSON.stringify(toolRequest)).toContain("call_source")
    expect(JSON.stringify(toolRequest)).toContain("hello")

    const allVariants = nativeFixture()
    allVariants.messages.push(
      { id: "msg_system", type: "system", text: "Historical update", time: { created: 1100 } },
      { id: "msg_synthetic", type: "synthetic", text: "Background result", time: { created: 1101 } },
      { id: "msg_skill", type: "skill", skill: "review", name: "Review", text: "Review instructions", time: { created: 1102 } },
      { id: "msg_shell", type: "shell", shellID: "sh_source", command: "echo historical", status: "running", output: { output: "historical", cursor: 10, size: 10, truncated: false }, time: { created: 1103 } },
      { id: "msg_idle", type: "idle", outcome: "interrupted", time: { created: 1104 } },
    )
    const withReasoning = allVariants.messages[1]!
    if (withReasoning.type !== "assistant") throw new Error()
    withReasoning.content.unshift({ type: "reasoning", text: "Historical reasoning", native: { signature: "source-only" } })
    const variants = prepareImport({ format: "native", data: allVariants }, destination)
    const requestsBeforeVariants = server.requests.length
    await adapter.commit(variants)
    expect(server.requests).toHaveLength(requestsBeforeVariants)
    expect(fingerprint((await server.client.experimental.session.export({ sessionID: variants.pending.sessionID })).messages)).toBe(variants.pending.historyFingerprint)

    // B1: provider-native checkpoint (empty text) must not truncate earlier history.
    const checkpointSource = nativeFixture()
    checkpointSource.messages = [
      { id: "msg_pre", type: "user", text: "Pre-checkpoint requirement XYZ", time: { created: 3000 } },
      { id: "msg_pre_a", type: "assistant", agent: "build", model: { providerID: "fixture", id: "echo" }, time: { created: 3001, completed: 3002 }, finish: "stop", content: [{ type: "text", text: "Pre-checkpoint answer" }] },
      { id: "msg_native_checkpoint", type: "compaction", status: "completed", reason: "auto", time: { created: 3003 }, summary: "", native: { messages: [] } },
    ]
    const checkpointCopy = await adapter.commit(prepareImport({ format: "native", data: checkpointSource }, destination))
    await server.client.session.prompt({ sessionID: checkpointCopy.id, text: "Continue after native checkpoint." })
    await server.client.experimental.session.wait({ sessionID: checkpointCopy.id }, { signal: AbortSignal.timeout(30_000) })
    const nativeCheckpointRequest = server.requests.find(r => JSON.stringify(r).includes("Continue after native checkpoint."))
    expect(JSON.stringify(nativeCheckpointRequest)).toContain("Pre-checkpoint requirement XYZ")

    // B2: hosted tool becomes provider-neutral text and still continues.
    const hostedSource = nativeFixture()
    hostedSource.messages = hostedSource.messages.slice(0, 2)
    const hostedAssistant = hostedSource.messages[1]!
    if (hostedAssistant.type !== "assistant") throw new Error()
    const hostedTool = hostedAssistant.content[1]!
    if (hostedTool.type !== "tool") throw new Error()
    hostedTool.name = "web_search_preview"
    hostedTool.executed = true
    hostedTool.native = { type: "server_tool_use", result: [{ type: "web_search_result" }] }
    const hostedCopy = await adapter.commit(prepareImport({ format: "native", data: hostedSource }, destination))
    await server.client.session.prompt({ sessionID: hostedCopy.id, text: "Summarize the hosted tool history." })
    await server.client.experimental.session.wait({ sessionID: hostedCopy.id }, { signal: AbortSignal.timeout(30_000) })
    const hostedRequest = server.requests.find(r => JSON.stringify(r).includes("Summarize the hosted tool history."))
    expect(JSON.stringify(hostedRequest)).toContain("Imported hosted tool")
    expect(JSON.stringify(hostedRequest)).toContain("hello")

    // B5: a staged revert on a live session excludes boundary+tail from the copy.
    const live = await server.client.session.create({ location: { directory: server.project }, title: "Revert source" })
    await server.client.session.prompt({ sessionID: live.id, text: "Turn that will be undone" })
    await server.client.experimental.session.wait({ sessionID: live.id }, { signal: AbortSignal.timeout(30_000) })
    const liveMessages = await server.client.session.context({ sessionID: live.id })
    const assistantMessage = liveMessages.find(m => m.type === "assistant")!
    await server.client.session.revert.stage({ sessionID: live.id, messageID: assistantMessage.id })
    const stagedExport = await adapter.export(live.id)
    expect(stagedExport.info.revert?.messageID).toBe(assistantMessage.id)
    const revertPrepared = prepareImport({ format: "native", data: stagedExport }, destination)
    expect(revertPrepared.data.messages.some(m => m.id === assistantMessage.id)).toBe(false)
    expect(JSON.stringify(revertPrepared.data.info.metadata)).toContain("revertedMessages")
    const revertCopy = await adapter.commit(revertPrepared)
    await server.client.session.prompt({ sessionID: revertCopy.id, text: "Continue after undo copy." })
    await server.client.experimental.session.wait({ sessionID: revertCopy.id }, { signal: AbortSignal.timeout(30_000) })
    const revertRequest = server.requests.find(r => JSON.stringify(r).includes("Continue after undo copy."))
    expect(JSON.stringify(revertRequest?.messages)).not.toContain("Fixture response")

    // B7: moving an imported session does not break recovery identity.
    const movedPrepared = prepareImport({ format: "transcript", data: transcript }, destination)
    await adapter.commit(movedPrepared)
    await server.client.session.move({ sessionID: movedPrepared.pending.sessionID, directory: other })
    expect((await adapter.reconcile(movedPrepared.pending))?.id).toBe(movedPrepared.pending.sessionID)

    await server.stop()
    server = await startServer(directory)
    const cold = await new OpenCodeAdapter(server.client).destination({ directory: server.project }, {})
    expect(cold.model).toEqual({ providerID: "fixture", id: "echo" })
    expect(cold.agent).toBe("build")
    const restored = await server.client.experimental.session.export({ sessionID: clone.pending.sessionID })
    expect(fingerprint(restored.messages)).toBe(clone.pending.historyFingerprint)
    expect(server.requests).toHaveLength(0)
  } finally {
    await server.stop()
    await server.remove()
  }
}, 120_000)
