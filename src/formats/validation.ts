import Ajv2020 from "ajv/dist/2020.js"
import addFormats from "ajv-formats"
import type { ErrorObject } from "ajv"
import type { Issue } from "../types"

export function validator() {
  const ajv = new Ajv2020({ allErrors: false, strict: false, strictNumbers: true, validateFormats: true })
  addFormats(ajv)
  return ajv
}

export function issues(errors: ErrorObject[] | null | undefined, root = "$"): Issue[] {
  return (errors ?? []).slice(0, 30).map(error => {
    const parts = error.instancePath.split("/").slice(1).map(p => p.replaceAll("~1", "/").replaceAll("~0", "~"))
    const extra = error.params.missingProperty ?? error.params.additionalProperty
    if (extra) parts.push(extra)
    const path = root + parts.map(p => /^\d+$/.test(p) ? `[${p}]` : /^[A-Za-z_$][\w$]*$/.test(p) ? `.${p}` : `[${JSON.stringify(p)}]`).join("")
    const detail = error.params.allowedValues ? ` (${error.params.allowedValues.join(", ")})` : ""
    return { code: error.keyword, path, message: `${error.message ?? "Invalid value"}${detail}` }
  })
}
