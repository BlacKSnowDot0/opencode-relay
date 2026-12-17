import type { ValidateFunction } from "ajv"
import schema from "../../schemas/transcript-v1.schema.json"
import type { Transcript } from "../types"
import { ImportError, fail } from "../errors"
import { issues, validator } from "./validation"
import { checkStructure, MAX_MESSAGES } from "../limits"

let compiled: ValidateFunction<Transcript> | undefined

function getValidator(): ValidateFunction<Transcript> {
  return compiled ??= validator().compile<Transcript>(schema)
}

export function parseTranscript(value: unknown): Transcript {
  checkStructure(value)
  const validate = getValidator()
  if (!validate(value)) throw new ImportError(issues(validate.errors))
  if (value.messages.length > MAX_MESSAGES) fail("message_limit", `At most ${MAX_MESSAGES} messages are supported`, "$.messages")
  value.messages.forEach((message, index) => {
    if (message.timestamp && !Number.isFinite(Date.parse(message.timestamp))) fail("date_time", "Timestamp must be representable as a date", `$.messages[${index}].timestamp`)
  })
  return value
}
