import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const executable = process.env.OPENCODE_DESKTOP ?? Bun.which("opencode-desktop") ??
  join(process.env.LOCALAPPDATA ?? "", "Programs", "ai.opencode.desktop", "opencode-desktop.exe")
const root = await mkdtemp(join(tmpdir(), "import-index-"))
try {
  // --tree selects the offline headless fixture. Allow the async plugin
  // scanner to finish before asking for the index.
  const proc = Bun.spawn([executable, "--tree", "--frames", "120", "--plugin-dir", resolve("gui"), "--plugin-index"], {
    env: {
      ...process.env, HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
      XDG_CONFIG_HOME: root, XDG_DATA_HOME: root, XDG_STATE_HOME: root, XDG_CACHE_HOME: root, OPENCODE_CONFIG_DIR: root,
    },
    timeout: 20000, stdout: "pipe", stderr: "pipe",
  })
  const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  const lines = (stdout + "\n" + stderr).split("\n").filter(line => line.includes("opencode-import"))
  console.log(lines.join("\n"))
  if (code || !lines.some(line => line.includes("Dev, On")) || lines.filter(line => line.includes("command: opencode-import.")).length !== 9)
    throw Error(`Desktop failed to register the import plugin (exit ${code})\n${stderr.slice(0, 500)}`)
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
