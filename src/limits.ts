import { fail } from "./errors"

export const MAX_DEPTH = 64
export const MAX_NODES = 200_000
export const MAX_MESSAGES = 10_000

// Iterative and bounded: run before recursive schema, cloning, or hashing work.
export function checkStructure(value: unknown): void {
  const pending = [{ value, path: "$", depth: 0 }]
  let visited = 0
  while (pending.length) {
    const current = pending.pop()!
    if (++visited > MAX_NODES) fail("structure_limit", `Document exceeds ${MAX_NODES} values`, current.path)
    if (current.depth > MAX_DEPTH) fail("depth_limit", `Document nesting exceeds ${MAX_DEPTH} levels`, current.path)
    if (typeof current.value === "number" && !Number.isFinite(current.value)) fail("non_finite", "Numbers must be finite", current.path)
    if (!current.value || typeof current.value !== "object") continue
    const count = Array.isArray(current.value) ? current.value.length : Object.keys(current.value).length
    if (visited + pending.length + count > MAX_NODES) fail("structure_limit", `Document exceeds ${MAX_NODES} values`, current.path)
    for (const [key, child] of Object.entries(current.value)) {
      const suffix = Array.isArray(current.value) ? `[${key}]` : /^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`
      pending.push({ value: child, path: current.path + suffix, depth: current.depth + 1 })
    }
  }
}
