import { expect, test } from "bun:test"
import { join } from "node:path"
import { desktop } from "../test/desktop-host"
import { transcript } from "../test/fixtures"
import { startServer } from "./server"

test("Desktop source uses local RPC and imports files, paste and cross-server sessions with recovery", async () => {
  const local = await startServer(undefined, [process.cwd()])
  let remote: typeof local | undefined
  try {
    let interrupt = false
    async function RequestAsync(method: string, path: string, body: any, options: any) {
      const server = options.server === "local" ? local : remote!
      const url = new URL(path, server.url)
      if (options.directory) url.searchParams.set("location[directory]", options.directory)
      if (interrupt && path.endsWith("/export")) return { ok: false, status: 0, error: "fixture disconnected" }
      const r = await fetch(url, {
        method, headers: { ...server.headers, "content-type": "application/json" }, body: JSON.stringify(body),
      })
      return { ok: r.ok, status: r.status, json: await r.json() as any }
    }
    // Discovery is asynchronous. Wait for the default location used by the
    // GUI, which can have a different canonical path on Windows.
    const deadline = Date.now() + 15000
    while (true) {
      const plugins = await RequestAsync("GET", "/api/plugin", undefined, { server: "local" })
      const plugin = plugins.json.data?.find((p: any) => p.id === "opencode-import")
      if (plugin?.state.status === "active" && plugin.features?.gui) {
        expect(plugin.features).toMatchObject({ server: true, gui: true, tui: true })
        break
      }
      if (Date.now() >= deadline) throw Error(`Plugin failed to activate: ${JSON.stringify(plugin)}`)
      await Bun.sleep(100)
    }
    const gui = await RequestAsync("GET", "/api/plugin/gui?id=opencode-import", undefined, { server: "local" })
    expect(gui.json.data.manifest).toEndWith("plugin.toml")
    const file = join(local.project, "test transcript.json")
    await Bun.write(file, JSON.stringify(transcript))
    const h = desktop(gui.json.data.directory, {
      Server: { RequestAsync, EncodeUri: encodeURIComponent },
      Workspace: { PickFileAsync: () => [file], PickDirectoryAsync: () => local.project },
      Process: {
        async RunAsync(spec: any) {
          const child = Bun.spawn([spec.program, ...spec.args], { stdin: Buffer.from(spec.stdin), stdout: "pipe", stderr: "pipe" })
          const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
          return { ok: code === 0, stdout, stderr }
        },
      },
    })
    let edit = false, cancel = false
    h.host.Dialog.Open = (id?: string) => {
      const view = { Memo: (_: any, __: any, fn: Function) => fn(), Handler: (fn: Function) => fn }
      if (id === "paste") {
        h.editors[1].SetText("# Example\n\n## User\nPrivate text\n\n## Assistant\nDone")
        h.dialogs.paste.render(view).children[3].props.onSubmit()
        return
      }
      if (cancel) return h.dialogs.review.onDismiss()
      if (edit) {
        h.editors[3].SetText("Edited question")
        const nodes = (root: any): any[] => [root, ...(Array.isArray(root.children) ? root.children.flatMap(nodes) : [])]
        const click = (name: string) => nodes(h.dialogs.review.render(view)).find(n => n.props.text === name).props.onPress()
        click("Add after")
        click("System update")
        h.editors[3].SetText("Saved project update")
      }
      const footer = h.dialogs.review.render(view).children.at(-1)
      footer.children[1].props.onPress()
    }
    await h.commands["import-file"].run()
    expect(h.errors).toEqual([])
    const first = h.stores["history-v1"][0]
    expect(first.source.path).toBe(file)
    expect(first.count).toBe(2)
    expect(h.opened[0].sessionId).toBe(first.sessionID)

    await h.commands.import.run('paste --title "Pasted fixture"')
    expect(h.errors).toEqual([])
    expect(h.stores["history-v1"][0].title).toBe("Pasted fixture")
    expect(JSON.stringify(h.stores)).not.toContain("Private text")
    expect(h.editors[1].Text()).toBe("")

    interrupt = true
    await h.commands.import.run(`"${file}"`)
    expect(h.errors.pop()).toContain("fixture disconnected")
    const pending = h.stores["pending-v1"][0]
    interrupt = false
    h.choices.push(pending.operationID, "open")
    await h.commands.recover.run()
    expect(h.errors).toEqual([])
    expect(h.stores["pending-v1"]).toEqual([])
    expect(h.stores["history-v1"][0].sessionID).toBe(pending.sessionID)
    h.choices.push(first.operationID, "repeat")
    await h.commands.history.run()
    expect(h.stores["history-v1"]).toHaveLength(4)
    h.choices.push(first.operationID, "remove")
    await h.commands.history.run()
    expect(h.stores["history-v1"]).toHaveLength(3)

    remote = await startServer()
    h.host.Servers.List = () => [{ key: "local", name: "Local", isLocal: true }, { key: "remote", name: "Remote", isLocal: false }]
    h.choices.push("session", "remote", "switch", "local", first.sessionID)
    h.host.Dialog.PromptAsync = () => remote!.project
    await h.commands["import-to-server"].run()
    expect(h.errors).toEqual([])
    const copy = h.stores["history-v1"][0]
    expect(copy.serverID).toBe("remote")
    expect(copy.source.server).toBe("local")
    expect((await remote.client.experimental.session.export({ sessionID: copy.sessionID })).messages).toHaveLength(2)
    h.host.Servers.List = () => [{ key: "local", name: "Local", isLocal: true }]
    cancel = true
    await h.commands["import-file"].run()
    expect(h.stores["history-v1"][0].sessionID).toBe(copy.sessionID)
    expect(h.editors[3].Text()).toBe("")
    cancel = false
    edit = true
    h.choices.push(first.sessionID)
    await h.commands.edit.run()
    expect(h.errors).toEqual([])
    const saved = h.stores["history-v1"][0]
    expect(saved.sessionID).not.toBe(first.sessionID)
    const savedCopy = await local.client.experimental.session.export({ sessionID: saved.sessionID })
    expect(savedCopy.messages[0]).toMatchObject({ text: "Edited question" })
    expect(savedCopy.messages[1]).toMatchObject({ type: "system", text: "Saved project update" })
    expect(savedCopy.messages[2]).toMatchObject({ type: "assistant" })
    expect((await local.client.experimental.session.export({ sessionID: first.sessionID })).messages[0]).toMatchObject({ text: transcript.messages[0]!.content })
    edit = false
    const chat = (title: string) => ({
      title, current_node: "a", mapping: { a: { parent: null, message: {
        author: { role: "user" }, content: { content_type: "text", parts: [title] },
      } } },
    })
    await Bun.write(file, JSON.stringify([chat("First chat"), chat("Second chat")]))
    h.choices.push("1")
    await h.commands["import-file"].run()
    expect(h.errors).toEqual([])
    const selected = h.stores["history-v1"][0]
    expect(selected.title).toBe("Second chat")
    const imported = await local.client.experimental.session.export({ sessionID: selected.sessionID })
    expect(imported.messages[0]).toMatchObject({ text: "Second chat" })
    expect(JSON.stringify(imported)).not.toContain("First chat")
    expect([...local.requests, ...remote.requests]).toEqual([])
  } finally {
    for (const server of [remote, local]) if (server) { await server.stop(); await server.remove() }
  }
})
