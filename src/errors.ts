import type { Issue } from "./types"

export class ImportError extends Error {
  constructor(public readonly issues: Issue[], public readonly exitCode = 1) {
    super(issues.map(i => i.path === "$" ? i.message : `${i.path}: ${i.message}`).join("\n"))
    this.name = "ImportError"
  }
}

export function fail(code: string, message: string, path = "$", exitCode = 1): never {
  throw new ImportError([{ code, path, message }], exitCode)
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function errorTag(error: unknown): string | undefined {
  return isRecord(error) && typeof error._tag === "string" ? error._tag : undefined
}
