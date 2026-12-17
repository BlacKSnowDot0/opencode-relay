import { mkdir, rm } from "node:fs/promises"

await rm("dist", { recursive: true, force: true })
await mkdir("dist", { recursive: true })
const result = await Bun.build({
  entrypoints: ["src/index.ts", "src/server.ts", "src/tui.ts", "src/validate-cli.ts"],
  outdir: "dist",
  target: "node",
  format: "esm",
  packages: "external",
  splitting: true,
  sourcemap: "external",
})
if (!result.success) throw new AggregateError(result.logs, "Build failed")
