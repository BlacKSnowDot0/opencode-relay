import type { ValidateFunction } from "ajv"
import type { SessionMessageInfo, SessionTransferData } from "@opencode/client"
import schema from "../../schemas/native-v2.schema.json"
import { ImportError, fail, isRecord } from "../errors"
import { issues, validator } from "./validation"
import { checkStructure, MAX_MESSAGES } from "../limits"

// OpenCode adds optional fields across 2.x releases (and older 2.0.x exports
// carry legacy provider fields). Keep required fields, types, and the root
// { info, messages } envelope strict while allowing additive nested properties.
function relax(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(relax)
  if (!isRecord(value)) return value
  const next: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    if (key === "additionalProperties" && child === false) continue
    next[key] = relax(child)
  }
  return next
}

const variants = {
  user: "User", assistant: "Assistant", synthetic: "Synthetic", system: "System", skill: "Skill", shell: "Shell", idle: "Idle",
  "agent-switched": "AgentSelected", "model-switched": "ModelSelected", "location-switched": "LocationSwitched",
  "compaction:running": "Compaction.Running", "compaction:completed": "Compaction.Completed", "compaction:failed": "Compaction.Failed",
}

interface NativeValidators {
  envelope: ValidateFunction
  messages: Map<string, ValidateFunction<SessionMessageInfo>>
}

let compiled: NativeValidators | undefined

function getValidators(): NativeValidators {
  if (compiled) return compiled
  const ajv = validator().addSchema(relax(schema) as object, "native")
  compiled = {
    envelope: ajv.compile({
      type: "object", required: ["info", "messages"], additionalProperties: false,
      properties: {
        info: { $ref: "native#/components/schemas/Session.Info" },
        messages: { type: "array", maxItems: MAX_MESSAGES },
      },
    }),
    messages: new Map(Object.entries(variants).map(([key, name]) => [key,
      ajv.compile<SessionMessageInfo>({ $ref: `native#/components/schemas/Session.Message.${name}` }),
    ])),
  }
  return compiled
}

function timestamp(value: number, path: string) {
  if (!Number.isInteger(value) || Math.abs(value) > 8_640_000_000_000_000) fail("timestamp", "Expected an integer timestamp within JavaScript's date range", path)
}

function times(value: object, path: string) {
  for (const [key, time] of Object.entries(value)) if (time !== undefined) timestamp(time, `${path}.${key}`)
}

export function parseNative(value: unknown): SessionTransferData {
  checkStructure(value)
  const { envelope: validateEnvelope, messages: validators } = getValidators()
  if (!validateEnvelope(value)) throw new ImportError(issues(validateEnvelope.errors))
  const data = value as SessionTransferData
  times(data.info.time, "$.info.time")
  const ids = new Set<string>()
  for (const [index, raw] of data.messages.entries()) {
    const root = `$.messages[${index}]`
    if (!isRecord(raw)) fail("message", "Expected a message object", root)
    const key = raw.type === "compaction" ? `compaction:${raw.status}` : raw.type
    const validate = typeof key === "string" ? validators.get(key) : undefined
    if (!validate) fail("message_type", "Unsupported native message type or compaction status", `${root}.type`)
    if (!validate(raw)) throw new ImportError(issues(validate.errors, root))
    const message = raw as SessionMessageInfo
    times(message.time, `${root}.time`)
    if (message.type === "assistant") {
      message.content.forEach((part, partIndex) => {
        if (part.type !== "text" && part.time) times(part.time, `${root}.content[${partIndex}].time`)
      })
      if (message.retry) timestamp(message.retry.at, `${root}.retry.at`)
    }
    if (ids.has(message.id)) fail("duplicate_id", `Duplicate message ID ${message.id}`, `$.messages[${index}].id`)
    ids.add(message.id)
  }
  if (data.info.revert && !ids.has(data.info.revert.messageID)) fail("revert_boundary", "The staged revert references a missing message", "$.info.revert.messageID")
  return data
}
