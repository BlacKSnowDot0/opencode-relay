// Runs under Node because ConPTY's native addon uses Node's addon ABI.
import { spawn } from "@lydell/node-pty"
import { readFileSync } from "node:fs"
import { createInterface } from "node:readline"

const options = JSON.parse(readFileSync(process.argv[2], "utf8"))
const terminal = spawn(options.executable, options.args, {
  name: "xterm-256color", cols: options.cols ?? 120, rows: options.rows ?? 40, cwd: options.cwd,
  env: { ...options.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
})
const emit = value => process.stdout.write(JSON.stringify(value) + "\n")
terminal.onData(data => emit({ type: "data", data }))
terminal.onExit(event => { emit({ type: "exit", ...event }); process.exit(0) })
createInterface({ input: process.stdin }).on("line", line => {
  const command = JSON.parse(line)
  if (command.write !== undefined) terminal.write(command.write)
  if (command.kill) { terminal.kill(); setTimeout(() => process.exit(0), 100).unref() }
})
