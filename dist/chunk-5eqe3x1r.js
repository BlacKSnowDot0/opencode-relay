// src/errors.ts
class ImportError extends Error {
  issues;
  exitCode;
  constructor(issues, exitCode = 1) {
    super(issues.map((i) => i.path === "$" ? i.message : `${i.path}: ${i.message}`).join(`
`));
    this.issues = issues;
    this.exitCode = exitCode;
    this.name = "ImportError";
  }
}
function fail(code, message, path = "$", exitCode = 1) {
  throw new ImportError([{ code, path, message }], exitCode);
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function errorTag(error) {
  return isRecord(error) && typeof error._tag === "string" ? error._tag : undefined;
}
// schemas/transcript-v1.schema.json
var transcript_v1_schema_default = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "urn:opencode-import:transcript:1",
  title: "OpenCode portable transcript v1",
  type: "object",
  required: ["format", "version", "messages"],
  additionalProperties: false,
  properties: {
    $schema: { type: "string" },
    format: { const: "opencode-transcript" },
    version: { const: 1 },
    title: { type: "string", minLength: 1 },
    messages: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        required: ["role", "content"],
        additionalProperties: false,
        properties: {
          role: { enum: ["user", "assistant"] },
          content: { type: "string" },
          timestamp: { type: "string", format: "date-time" }
        }
      }
    }
  }
};

// src/formats/validation.ts
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
function validator() {
  const ajv = new Ajv2020({ allErrors: false, strict: false, strictNumbers: true, validateFormats: true });
  addFormats(ajv);
  return ajv;
}
function issues(errors, root = "$") {
  return (errors ?? []).slice(0, 30).map((error) => {
    const parts = error.instancePath.split("/").slice(1).map((p) => p.replaceAll("~1", "/").replaceAll("~0", "~"));
    const extra = error.params.missingProperty ?? error.params.additionalProperty;
    if (extra)
      parts.push(extra);
    const path = root + parts.map((p) => /^\d+$/.test(p) ? `[${p}]` : /^[A-Za-z_$][\w$]*$/.test(p) ? `.${p}` : `[${JSON.stringify(p)}]`).join("");
    const detail = error.params.allowedValues ? ` (${error.params.allowedValues.join(", ")})` : "";
    return { code: error.keyword, path, message: `${error.message ?? "Invalid value"}${detail}` };
  });
}

// src/limits.ts
var MAX_DEPTH = 64;
var MAX_NODES = 200000;
var MAX_MESSAGES = 1e4;
function checkStructure(value) {
  const pending = [{ value, path: "$", depth: 0 }];
  let visited = 0;
  while (pending.length) {
    const current = pending.pop();
    if (++visited > MAX_NODES)
      fail("structure_limit", `Document exceeds ${MAX_NODES} values`, current.path);
    if (current.depth > MAX_DEPTH)
      fail("depth_limit", `Document nesting exceeds ${MAX_DEPTH} levels`, current.path);
    if (typeof current.value === "number" && !Number.isFinite(current.value))
      fail("non_finite", "Numbers must be finite", current.path);
    if (!current.value || typeof current.value !== "object")
      continue;
    const count = Array.isArray(current.value) ? current.value.length : Object.keys(current.value).length;
    if (visited + pending.length + count > MAX_NODES)
      fail("structure_limit", `Document exceeds ${MAX_NODES} values`, current.path);
    for (const [key, child] of Object.entries(current.value)) {
      const suffix = Array.isArray(current.value) ? `[${key}]` : /^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
      pending.push({ value: child, path: current.path + suffix, depth: current.depth + 1 });
    }
  }
}

// src/formats/transcript.ts
var compiled;
function getValidator() {
  return compiled ??= validator().compile(transcript_v1_schema_default);
}
function parseTranscript(value) {
  checkStructure(value);
  const validate = getValidator();
  if (!validate(value))
    throw new ImportError(issues(validate.errors));
  if (value.messages.length > MAX_MESSAGES)
    fail("message_limit", `At most ${MAX_MESSAGES} messages are supported`, "$.messages");
  value.messages.forEach((message, index) => {
    if (message.timestamp && !Number.isFinite(Date.parse(message.timestamp)))
      fail("date_time", "Timestamp must be representable as a date", `$.messages[${index}].timestamp`);
  });
  return value;
}
// schemas/native-v2.schema.json
var native_v2_schema_default = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $comment: "Generated from the OpenCode 2.7.0 server /openapi.json by integration/probe.ts",
  $ref: "#/components/schemas/SessionTransfer.Data",
  components: {
    schemas: {
      "SessionTransfer.Data": {
        type: "object",
        properties: {
          info: {
            $ref: "#/components/schemas/Session.Info"
          },
          messages: {
            type: "array",
            items: {
              $ref: "#/components/schemas/Session.Message.Info"
            }
          }
        },
        required: [
          "info",
          "messages"
        ],
        additionalProperties: false
      },
      "Session.Info": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Session.ID"
          },
          parentID: {
            $ref: "#/components/schemas/Session.ID"
          },
          fork: {
            type: "object",
            properties: {
              sessionID: {
                $ref: "#/components/schemas/Session.ID"
              },
              boundary: {
                $ref: "#/components/schemas/Session.ForkBoundary"
              }
            },
            required: [
              "sessionID",
              "boundary"
            ],
            additionalProperties: false
          },
          projectID: {
            $ref: "#/components/schemas/Project.ID"
          },
          agent: {
            $ref: "#/components/schemas/Agent.ID"
          },
          model: {
            $ref: "#/components/schemas/Model.Ref"
          },
          cost: {
            $ref: "#/components/schemas/Money.USD"
          },
          tokens: {
            $ref: "#/components/schemas/TokenUsage.Info"
          },
          outcome: {
            type: "string",
            enum: [
              "succeeded",
              "failed",
              "interrupted"
            ]
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              },
              updated: {
                type: "number"
              },
              busy: {
                type: "number"
              },
              idle: {
                type: "number"
              },
              viewed: {
                type: "number"
              },
              archived: {
                type: "number"
              }
            },
            required: [
              "created",
              "updated"
            ],
            additionalProperties: false
          },
          title: {
            type: "string"
          },
          subpath: {
            $ref: "#/components/schemas/RelativePath"
          },
          metadata: {
            $ref: "#/components/schemas/Session.Metadata"
          },
          permissions: {
            $ref: "#/components/schemas/Permission.Ruleset"
          },
          revert: {
            $ref: "#/components/schemas/Session.Revert"
          },
          location: {
            $ref: "#/components/schemas/Location.PublicRef"
          }
        },
        required: [
          "id",
          "projectID",
          "cost",
          "tokens",
          "time",
          "location"
        ],
        additionalProperties: false
      },
      "Session.ID": {
        type: "string",
        pattern: "^ses"
      },
      "Session.ForkBoundary": {
        anyOf: [
          {
            type: "object",
            properties: {
              type: {
                type: "string",
                enum: [
                  "before"
                ]
              },
              messageID: {
                $ref: "#/components/schemas/Session.Message.ID"
              }
            },
            required: [
              "type",
              "messageID"
            ],
            additionalProperties: false
          },
          {
            type: "object",
            properties: {
              type: {
                type: "string",
                enum: [
                  "through"
                ]
              },
              messageID: {
                $ref: "#/components/schemas/Session.Message.ID"
              }
            },
            required: [
              "type",
              "messageID"
            ],
            additionalProperties: false
          }
        ]
      },
      "Session.Message.ID": {
        type: "string",
        pattern: "^msg_"
      },
      "Project.ID": {
        type: "string"
      },
      "Agent.ID": {
        type: "string"
      },
      "Model.Ref": {
        type: "object",
        properties: {
          id: {
            type: "string"
          },
          providerID: {
            $ref: "#/components/schemas/Provider.ID"
          },
          variant: {
            type: "string"
          }
        },
        required: [
          "id",
          "providerID"
        ],
        additionalProperties: false
      },
      "Provider.ID": {
        type: "string"
      },
      "Money.USD": {
        type: "number"
      },
      "TokenUsage.Info": {
        type: "object",
        properties: {
          input: {
            type: "number"
          },
          output: {
            type: "number"
          },
          reasoning: {
            type: "number"
          },
          cache: {
            type: "object",
            properties: {
              read: {
                type: "number"
              },
              write: {
                type: "number"
              }
            },
            required: [
              "read",
              "write"
            ],
            additionalProperties: false
          }
        },
        required: [
          "input",
          "output",
          "reasoning",
          "cache"
        ],
        additionalProperties: false
      },
      RelativePath: {
        type: "string"
      },
      "Session.Metadata": {
        type: "object"
      },
      "Permission.Ruleset": {
        type: "array",
        items: {
          $ref: "#/components/schemas/Permission.Rule"
        }
      },
      "Permission.Rule": {
        type: "object",
        properties: {
          action: {
            type: "string"
          },
          resource: {
            type: "string"
          },
          effect: {
            $ref: "#/components/schemas/Permission.Effect"
          }
        },
        required: [
          "action",
          "resource",
          "effect"
        ],
        additionalProperties: false
      },
      "Permission.Effect": {
        type: "string",
        enum: [
          "allow",
          "deny",
          "ask"
        ]
      },
      "Session.Revert": {
        type: "object",
        properties: {
          messageID: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          partID: {
            type: "string"
          },
          snapshot: {
            $ref: "#/components/schemas/Snapshot.ID"
          },
          files: {
            type: "array",
            items: {
              $ref: "#/components/schemas/FileDiff.Info"
            }
          }
        },
        required: [
          "messageID"
        ],
        additionalProperties: false
      },
      "Snapshot.ID": {
        type: "string"
      },
      "FileDiff.Info": {
        type: "object",
        properties: {
          file: {
            type: "string"
          },
          patch: {
            type: "string"
          },
          additions: {
            type: "integer",
            minimum: 0,
            maximum: 9007199254740991
          },
          deletions: {
            type: "integer",
            minimum: 0,
            maximum: 9007199254740991
          },
          status: {
            type: "string",
            enum: [
              "added",
              "deleted",
              "modified"
            ]
          },
          more: {
            type: "boolean",
            enum: [
              true
            ]
          }
        },
        required: [
          "file",
          "patch",
          "additions",
          "deletions",
          "status"
        ],
        additionalProperties: false
      },
      "Location.PublicRef": {
        type: "object",
        properties: {
          directory: {
            $ref: "#/components/schemas/AbsolutePath"
          }
        },
        required: [
          "directory"
        ],
        additionalProperties: false
      },
      AbsolutePath: {
        type: "string"
      },
      "Session.Message.Info": {
        anyOf: [
          {
            $ref: "#/components/schemas/Session.Message.AgentSelected"
          },
          {
            $ref: "#/components/schemas/Session.Message.ModelSelected"
          },
          {
            $ref: "#/components/schemas/Session.Message.LocationSwitched"
          },
          {
            $ref: "#/components/schemas/Session.Message.User"
          },
          {
            $ref: "#/components/schemas/Session.Message.Synthetic"
          },
          {
            $ref: "#/components/schemas/Session.Message.System"
          },
          {
            $ref: "#/components/schemas/Session.Message.Skill"
          },
          {
            $ref: "#/components/schemas/Session.Message.Shell"
          },
          {
            $ref: "#/components/schemas/Session.Message.Assistant"
          },
          {
            $ref: "#/components/schemas/Session.Message.Compaction"
          },
          {
            $ref: "#/components/schemas/Session.Message.Idle"
          }
        ]
      },
      "Session.Message.AgentSelected": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          type: {
            type: "string",
            enum: [
              "agent-switched"
            ]
          },
          agent: {
            $ref: "#/components/schemas/Agent.ID"
          },
          previous: {
            $ref: "#/components/schemas/Agent.ID"
          }
        },
        required: [
          "id",
          "time",
          "type",
          "agent"
        ],
        additionalProperties: false
      },
      "Session.Message.ModelSelected": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          type: {
            type: "string",
            enum: [
              "model-switched"
            ]
          },
          model: {
            $ref: "#/components/schemas/Model.Ref"
          },
          previous: {
            $ref: "#/components/schemas/Model.Ref"
          }
        },
        required: [
          "id",
          "time",
          "type",
          "model"
        ],
        additionalProperties: false
      },
      "Session.Message.LocationSwitched": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          type: {
            type: "string",
            enum: [
              "location-switched"
            ]
          },
          projectID: {
            $ref: "#/components/schemas/Project.ID"
          },
          subpath: {
            $ref: "#/components/schemas/RelativePath"
          },
          location: {
            $ref: "#/components/schemas/Location.PublicRef"
          },
          previous: {
            anyOf: [
              {
                type: "object",
                properties: {
                  location: {
                    $ref: "#/components/schemas/Location.PublicRef"
                  },
                  projectID: {
                    $ref: "#/components/schemas/Project.ID"
                  },
                  subpath: {
                    $ref: "#/components/schemas/RelativePath"
                  }
                },
                required: [
                  "location"
                ],
                additionalProperties: false
              },
              {
                type: "null"
              }
            ]
          }
        },
        required: [
          "id",
          "time",
          "type",
          "location"
        ],
        additionalProperties: false
      },
      "Session.Message.User": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          text: {
            type: "string"
          },
          files: {
            type: "array",
            items: {
              $ref: "#/components/schemas/Prompt.FileAttachment"
            }
          },
          agents: {
            type: "array",
            items: {
              $ref: "#/components/schemas/Prompt.AgentAttachment"
            }
          },
          skills: {
            type: "array",
            items: {
              $ref: "#/components/schemas/Prompt.SkillAttachment"
            }
          },
          type: {
            type: "string",
            enum: [
              "user"
            ]
          }
        },
        required: [
          "id",
          "time",
          "text",
          "type"
        ],
        additionalProperties: false
      },
      "Prompt.FileAttachment": {
        type: "object",
        properties: {
          data: {
            $ref: "#/components/schemas/Prompt.Base64"
          },
          mime: {
            type: "string"
          },
          source: {
            $ref: "#/components/schemas/Prompt.FileSource"
          },
          name: {
            type: "string"
          },
          description: {
            type: "string"
          },
          mention: {
            $ref: "#/components/schemas/Prompt.Mention"
          }
        },
        required: [
          "data",
          "mime",
          "source"
        ],
        additionalProperties: false
      },
      "Prompt.Base64": {
        type: "string",
        pattern: "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$"
      },
      "Prompt.FileSource": {
        anyOf: [
          {
            type: "object",
            properties: {
              type: {
                type: "string",
                enum: [
                  "inline"
                ]
              }
            },
            required: [
              "type"
            ],
            additionalProperties: false
          },
          {
            type: "object",
            properties: {
              type: {
                type: "string",
                enum: [
                  "uri"
                ]
              },
              uri: {
                type: "string"
              }
            },
            required: [
              "type",
              "uri"
            ],
            additionalProperties: false
          }
        ]
      },
      "Prompt.Mention": {
        type: "object",
        properties: {
          start: {
            type: "number"
          },
          end: {
            type: "number"
          },
          text: {
            type: "string"
          }
        },
        required: [
          "start",
          "end",
          "text"
        ],
        additionalProperties: false
      },
      "Prompt.AgentAttachment": {
        type: "object",
        properties: {
          name: {
            type: "string"
          },
          mention: {
            $ref: "#/components/schemas/Prompt.Mention"
          }
        },
        required: [
          "name"
        ],
        additionalProperties: false,
        description: "An agent @-mentioned in the prompt, such as @explore, to suggest the model use it. Only the @name in text reaches the model; this records which agent it names and doesn't change the session's own agent."
      },
      "Prompt.SkillAttachment": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Skill.ID"
          },
          name: {
            $ref: "#/components/schemas/Skill.Name"
          },
          text: {
            type: "string"
          },
          mention: {
            $ref: "#/components/schemas/Prompt.Mention"
          }
        },
        required: [
          "id",
          "name"
        ],
        additionalProperties: false
      },
      "Skill.ID": {
        type: "string"
      },
      "Skill.Name": {
        type: "string"
      },
      "Session.Message.Synthetic": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          text: {
            type: "string"
          },
          description: {
            type: "string"
          },
          type: {
            type: "string",
            enum: [
              "synthetic"
            ]
          }
        },
        required: [
          "id",
          "time",
          "text",
          "type"
        ],
        additionalProperties: false
      },
      "Session.Message.System": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          type: {
            type: "string",
            enum: [
              "system"
            ]
          },
          text: {
            type: "string"
          },
          description: {
            type: "string"
          }
        },
        required: [
          "id",
          "time",
          "type",
          "text"
        ],
        additionalProperties: false
      },
      "Session.Message.Skill": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          type: {
            type: "string",
            enum: [
              "skill"
            ]
          },
          skill: {
            $ref: "#/components/schemas/Skill.ID"
          },
          name: {
            $ref: "#/components/schemas/Skill.Name"
          },
          text: {
            type: "string"
          }
        },
        required: [
          "id",
          "time",
          "type",
          "skill",
          "name",
          "text"
        ],
        additionalProperties: false
      },
      "Session.Message.Shell": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              },
              completed: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          type: {
            type: "string",
            enum: [
              "shell"
            ]
          },
          shellID: {
            $ref: "#/components/schemas/Shell.ID"
          },
          command: {
            type: "string"
          },
          status: {
            type: "string",
            enum: [
              "running",
              "exited",
              "timeout",
              "killed"
            ]
          },
          exit: {
            anyOf: [
              {
                type: "number"
              },
              {
                type: "string",
                enum: [
                  "Infinity",
                  "-Infinity",
                  "NaN"
                ]
              }
            ]
          },
          output: {
            type: "object",
            properties: {
              output: {
                type: "string"
              },
              cursor: {
                type: "integer",
                minimum: 0,
                maximum: 9007199254740991
              },
              size: {
                type: "integer",
                minimum: 0,
                maximum: 9007199254740991
              },
              truncated: {
                type: "boolean"
              }
            },
            required: [
              "output",
              "cursor",
              "size",
              "truncated"
            ],
            additionalProperties: false
          }
        },
        required: [
          "id",
          "time",
          "type",
          "shellID",
          "command",
          "status"
        ],
        additionalProperties: false
      },
      "Shell.ID": {
        type: "string",
        pattern: "^sh_"
      },
      "Session.Message.Assistant": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              },
              firstToken: {
                type: "number"
              },
              streamed: {
                type: "number"
              },
              completed: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          type: {
            type: "string",
            enum: [
              "assistant"
            ]
          },
          agent: {
            $ref: "#/components/schemas/Agent.ID"
          },
          model: {
            $ref: "#/components/schemas/Model.Ref"
          },
          credentialID: {
            $ref: "#/components/schemas/Credential.ID"
          },
          content: {
            type: "array",
            items: {
              anyOf: [
                {
                  $ref: "#/components/schemas/Session.Message.Assistant.Text"
                },
                {
                  $ref: "#/components/schemas/Session.Message.Assistant.Reasoning"
                },
                {
                  $ref: "#/components/schemas/Session.Message.Assistant.Tool"
                }
              ]
            }
          },
          snapshot: {
            type: "object",
            properties: {
              start: {
                $ref: "#/components/schemas/Snapshot.ID"
              },
              end: {
                $ref: "#/components/schemas/Snapshot.ID"
              },
              files: {
                type: "array",
                items: {
                  $ref: "#/components/schemas/RelativePath"
                }
              }
            },
            additionalProperties: false
          },
          finish: {
            type: "string",
            enum: [
              "stop",
              "length",
              "tool-calls",
              "content-filter",
              "error",
              "unknown"
            ]
          },
          rawFinish: {
            type: "string"
          },
          native: {
            $ref: "#/components/schemas/Session.Message.Native"
          },
          cost: {
            $ref: "#/components/schemas/Money.USD"
          },
          tokens: {
            $ref: "#/components/schemas/TokenUsage.Info"
          },
          error: {
            $ref: "#/components/schemas/Session.StructuredError"
          },
          retry: {
            $ref: "#/components/schemas/Session.Message.Assistant.Retry"
          }
        },
        required: [
          "id",
          "time",
          "type",
          "agent",
          "model",
          "content"
        ],
        additionalProperties: false
      },
      "Credential.ID": {
        type: "string"
      },
      "Session.Message.Assistant.Text": {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: [
              "text"
            ]
          },
          text: {
            type: "string"
          },
          native: {
            $ref: "#/components/schemas/Session.Message.Native"
          }
        },
        required: [
          "type",
          "text"
        ],
        additionalProperties: false
      },
      "Session.Message.Native": {
        type: "object"
      },
      "Session.Message.Assistant.Reasoning": {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: [
              "reasoning"
            ]
          },
          text: {
            type: "string"
          },
          native: {
            $ref: "#/components/schemas/Session.Message.Native"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              },
              completed: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          }
        },
        required: [
          "type",
          "text"
        ],
        additionalProperties: false
      },
      "Session.Message.Assistant.Tool": {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: [
              "tool"
            ]
          },
          id: {
            type: "string"
          },
          name: {
            type: "string"
          },
          executed: {
            type: "boolean"
          },
          native: {
            $ref: "#/components/schemas/Session.Message.Native"
          },
          state: {
            anyOf: [
              {
                $ref: "#/components/schemas/Session.Message.ToolState.Streaming"
              },
              {
                $ref: "#/components/schemas/Session.Message.ToolState.Running"
              },
              {
                $ref: "#/components/schemas/Session.Message.ToolState.Completed"
              },
              {
                $ref: "#/components/schemas/Session.Message.ToolState.Error"
              }
            ]
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              },
              ran: {
                type: "number"
              },
              completed: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          }
        },
        required: [
          "type",
          "id",
          "name",
          "state",
          "time"
        ],
        additionalProperties: false
      },
      "Session.Message.ToolState.Streaming": {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: [
              "streaming"
            ]
          },
          input: {
            type: "string"
          }
        },
        required: [
          "status",
          "input"
        ],
        additionalProperties: false
      },
      "Session.Message.ToolState.Running": {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: [
              "running"
            ]
          },
          input: {
            type: "object"
          },
          metadata: {
            type: "object"
          },
          data: {}
        },
        required: [
          "status",
          "input",
          "metadata"
        ],
        additionalProperties: false
      },
      "Session.Message.ToolState.Completed": {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: [
              "completed"
            ]
          },
          input: {
            type: "object"
          },
          content: {
            type: "array",
            prefixItems: [
              {
                $ref: "#/components/schemas/Tool.Content"
              }
            ],
            minItems: 1,
            items: {
              $ref: "#/components/schemas/Tool.Content"
            }
          },
          metadata: {
            type: "object"
          }
        },
        required: [
          "status",
          "input",
          "content"
        ],
        additionalProperties: false
      },
      "Tool.Content": {
        anyOf: [
          {
            $ref: "#/components/schemas/Tool.TextContent"
          },
          {
            $ref: "#/components/schemas/Tool.FileContent"
          }
        ]
      },
      "Tool.TextContent": {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: [
              "text"
            ]
          },
          text: {
            type: "string"
          }
        },
        required: [
          "type",
          "text"
        ],
        additionalProperties: false
      },
      "Tool.FileContent": {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: [
              "file"
            ]
          },
          uri: {
            type: "string"
          },
          mime: {
            type: "string"
          },
          name: {
            anyOf: [
              {
                type: "string"
              },
              {
                type: "null"
              }
            ]
          }
        },
        required: [
          "type",
          "uri",
          "mime"
        ],
        additionalProperties: false
      },
      "Session.Message.ToolState.Error": {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: [
              "error"
            ]
          },
          input: {
            type: "object"
          },
          error: {
            $ref: "#/components/schemas/Session.StructuredError"
          },
          content: {
            type: "array",
            prefixItems: [
              {
                $ref: "#/components/schemas/Tool.Content"
              }
            ],
            minItems: 1,
            items: {
              $ref: "#/components/schemas/Tool.Content"
            }
          },
          metadata: {
            type: "object"
          }
        },
        required: [
          "status",
          "input",
          "error"
        ],
        additionalProperties: false
      },
      "Session.StructuredError": {
        type: "object",
        properties: {
          type: {
            type: "string"
          },
          message: {
            type: "string"
          },
          status: {
            type: "integer",
            minimum: 100,
            maximum: 599
          },
          response: {
            type: "object",
            properties: {
              body: {
                type: "string"
              }
            },
            required: [
              "body"
            ],
            additionalProperties: false
          },
          retryAfterMs: {
            type: "integer",
            minimum: 0,
            maximum: 9007199254740991
          }
        },
        required: [
          "type",
          "message"
        ],
        additionalProperties: false
      },
      "Session.Message.Assistant.Retry": {
        type: "object",
        properties: {
          attempt: {
            type: "integer",
            maximum: 9007199254740991,
            exclusiveMinimum: 0
          },
          at: {
            type: "number"
          },
          error: {
            $ref: "#/components/schemas/Session.StructuredError"
          }
        },
        required: [
          "attempt",
          "at",
          "error"
        ],
        additionalProperties: false
      },
      "Session.Message.Compaction": {
        anyOf: [
          {
            $ref: "#/components/schemas/Session.Message.Compaction.Running"
          },
          {
            $ref: "#/components/schemas/Session.Message.Compaction.Completed"
          },
          {
            $ref: "#/components/schemas/Session.Message.Compaction.Failed"
          }
        ]
      },
      "Session.Message.Compaction.Running": {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: [
              "compaction"
            ]
          },
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          status: {
            type: "string",
            enum: [
              "running"
            ]
          },
          reason: {
            type: "string",
            enum: [
              "auto",
              "manual"
            ]
          },
          summary: {
            type: "string"
          }
        },
        required: [
          "type",
          "id",
          "time",
          "status",
          "reason",
          "summary"
        ],
        additionalProperties: false
      },
      "Session.Message.Compaction.Completed": {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: [
              "compaction"
            ]
          },
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          status: {
            type: "string",
            enum: [
              "completed"
            ]
          },
          reason: {
            type: "string",
            enum: [
              "auto",
              "manual"
            ]
          },
          model: {
            $ref: "#/components/schemas/Model.Ref"
          },
          credentialID: {
            $ref: "#/components/schemas/Credential.ID"
          },
          native: {
            $ref: "#/components/schemas/Session.Message.Native"
          },
          summary: {
            type: "string"
          },
          cost: {
            $ref: "#/components/schemas/Money.USD"
          },
          tokens: {
            $ref: "#/components/schemas/TokenUsage.Info"
          }
        },
        required: [
          "type",
          "id",
          "time",
          "status",
          "reason",
          "summary"
        ],
        additionalProperties: false
      },
      "Session.Message.Compaction.Failed": {
        type: "object",
        properties: {
          type: {
            type: "string",
            enum: [
              "compaction"
            ]
          },
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          status: {
            type: "string",
            enum: [
              "failed"
            ]
          },
          reason: {
            type: "string",
            enum: [
              "auto",
              "manual"
            ]
          },
          error: {
            $ref: "#/components/schemas/Session.StructuredError"
          },
          cost: {
            $ref: "#/components/schemas/Money.USD"
          },
          tokens: {
            $ref: "#/components/schemas/TokenUsage.Info"
          }
        },
        required: [
          "type",
          "id",
          "time",
          "status",
          "reason",
          "error"
        ],
        additionalProperties: false
      },
      "Session.Message.Idle": {
        type: "object",
        properties: {
          id: {
            $ref: "#/components/schemas/Session.Message.ID"
          },
          metadata: {
            type: "object"
          },
          time: {
            type: "object",
            properties: {
              created: {
                type: "number"
              }
            },
            required: [
              "created"
            ],
            additionalProperties: false
          },
          type: {
            type: "string",
            enum: [
              "idle"
            ]
          },
          outcome: {
            type: "string",
            enum: [
              "succeeded",
              "failed",
              "interrupted"
            ]
          },
          error: {
            $ref: "#/components/schemas/Session.StructuredError"
          }
        },
        required: [
          "id",
          "time",
          "type",
          "outcome"
        ],
        additionalProperties: false
      }
    }
  }
};

// src/formats/native.ts
function relax(value) {
  if (Array.isArray(value))
    return value.map(relax);
  if (!isRecord(value))
    return value;
  const next = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "additionalProperties" && child === false)
      continue;
    next[key] = relax(child);
  }
  return next;
}
var variants = {
  user: "User",
  assistant: "Assistant",
  synthetic: "Synthetic",
  system: "System",
  skill: "Skill",
  shell: "Shell",
  idle: "Idle",
  "agent-switched": "AgentSelected",
  "model-switched": "ModelSelected",
  "location-switched": "LocationSwitched",
  "compaction:running": "Compaction.Running",
  "compaction:completed": "Compaction.Completed",
  "compaction:failed": "Compaction.Failed"
};
var compiled2;
function getValidators() {
  if (compiled2)
    return compiled2;
  const ajv = validator().addSchema(relax(native_v2_schema_default), "native");
  compiled2 = {
    envelope: ajv.compile({
      type: "object",
      required: ["info", "messages"],
      additionalProperties: false,
      properties: {
        info: { $ref: "native#/components/schemas/Session.Info" },
        messages: { type: "array", maxItems: MAX_MESSAGES }
      }
    }),
    messages: new Map(Object.entries(variants).map(([key, name]) => [
      key,
      ajv.compile({ $ref: `native#/components/schemas/Session.Message.${name}` })
    ]))
  };
  return compiled2;
}
function timestamp(value, path) {
  if (!Number.isInteger(value) || Math.abs(value) > 8640000000000000)
    fail("timestamp", "Expected an integer timestamp within JavaScript's date range", path);
}
function times(value, path) {
  for (const [key, time] of Object.entries(value))
    if (time !== undefined)
      timestamp(time, `${path}.${key}`);
}
function parseNative(value) {
  checkStructure(value);
  const { envelope: validateEnvelope, messages: validators } = getValidators();
  if (!validateEnvelope(value))
    throw new ImportError(issues(validateEnvelope.errors));
  const data = value;
  times(data.info.time, "$.info.time");
  const ids = new Set;
  for (const [index, raw] of data.messages.entries()) {
    const root = `$.messages[${index}]`;
    if (!isRecord(raw))
      fail("message", "Expected a message object", root);
    const key = raw.type === "compaction" ? `compaction:${raw.status}` : raw.type;
    const validate = typeof key === "string" ? validators.get(key) : undefined;
    if (!validate)
      fail("message_type", "Unsupported native message type or compaction status", `${root}.type`);
    if (!validate(raw))
      throw new ImportError(issues(validate.errors, root));
    const message = raw;
    times(message.time, `${root}.time`);
    if (message.type === "assistant") {
      message.content.forEach((part, partIndex) => {
        if (part.type !== "text" && part.time)
          times(part.time, `${root}.content[${partIndex}].time`);
      });
      if (message.retry)
        timestamp(message.retry.at, `${root}.retry.at`);
    }
    if (ids.has(message.id))
      fail("duplicate_id", `Duplicate message ID ${message.id}`, `$.messages[${index}].id`);
    ids.add(message.id);
  }
  if (data.info.revert && !ids.has(data.info.revert.messageID))
    fail("revert_boundary", "The staged revert references a missing message", "$.info.revert.messageID");
  return data;
}

// src/formats/markdown.ts
import { fromMarkdown } from "mdast-util-from-markdown";
function parseMarkdown(text) {
  const tree = fromMarkdown(text);
  const turns = [];
  let title;
  for (const node of tree.children) {
    const start = node.position.start.offset;
    const end = node.position.end.offset;
    const raw = text.slice(start, end);
    const role = node.type === "heading" && node.depth === 2 ? /^ {0,3}##[ \t]+(User|Assistant)(?:[ \t]+#+)?[ \t]*$/i.exec(raw) : null;
    if (role) {
      const newline = /^(\r\n|\n|\r)/.exec(text.slice(end))?.[0].length ?? 0;
      turns.push({ role: role[1].toLowerCase(), start, body: end + newline });
    } else if (turns.length === 0) {
      if (node.type === "heading" && node.depth === 1 && /^ {0,3}#[ \t]+/.test(raw) && title === undefined) {
        title = raw.replace(/^ {0,3}#[ \t]+/, "").replace(/[ \t]+#+[ \t]*$/, "").trim();
      } else {
        fail("markdown_preamble", "Only an optional # Title may precede the first ## User or ## Assistant heading", `line ${node.position.start.line}`);
      }
    }
  }
  if (turns.length === 0)
    fail("markdown_roles", "Expected top-level ## User or ## Assistant headings");
  return {
    format: "opencode-transcript",
    version: 1,
    ...title ? { title } : {},
    messages: turns.map((turn, i) => ({ role: turn.role, content: text.slice(turn.body, turns[i + 1]?.start ?? text.length) }))
  };
}

// src/formats/external.ts
class ConversationChoice extends ImportError {
  titles;
  constructor(titles) {
    super([{ code: "conversation_choice", path: "$", message: `This export contains ${titles.length} conversations. Choose one in Relay or provide a single conversation object.` }]);
    this.titles = titles;
  }
}
function add(messages, role, content) {
  if (role !== "user" && role !== "assistant")
    return;
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.flatMap((part) => {
    if (typeof part === "string")
      return [part];
    if (isRecord(part) && ["text", "input_text", "output_text", "audio_transcription"].includes(String(part.type ?? part.content_type)) && typeof part.text === "string")
      return [part.text];
    return [];
  }).join(`
`) : "";
  if (text.trim())
    messages.push({ role, content: text });
}
function converted(format, messages, title) {
  if (!messages.length)
    fail("no_dialogue", "No visible user or assistant text was found in this conversation");
  const name = typeof title === "string" && title.trim() ? title.trim() : undefined;
  return { format, data: parseTranscript({ format: "opencode-transcript", version: 1, ...name && { title: name }, messages }) };
}
function branch(nodes, leaf, key) {
  const seen = new Set, rows = [];
  while (leaf != null) {
    if (typeof leaf !== "string" || seen.has(leaf))
      fail("branch", "Invalid or cyclic conversation branch");
    const row = nodes.get(leaf);
    if (!row)
      fail("branch", "Missing parent in conversation branch; please use a complete export");
    seen.add(leaf);
    rows.push(row);
    leaf = row[key];
  }
  return rows.reverse();
}
var injected = /^\s*(?:# AGENTS\.md instructions\b[^]*<\/INSTRUCTIONS>|<(environment_context|user_instructions|skill|user_shell_command|turn_aborted|subagent_notification|hook_prompt)\b[^]*<\/\1>)\s*$/i;
function codex(list) {
  const messages = [];
  for (const row of list) {
    const m = row.payload;
    if (!isRecord(m))
      continue;
    if (row.type === "response_item" && m.type === "message") {
      add(messages, m.role, m.role === "user" && Array.isArray(m.content) ? m.content.filter((part) => !isRecord(part) || typeof part.text !== "string" || !injected.test(part.text)) : m.content);
    } else if (row.type === "event_msg" && m.type === "thread_rolled_back" && Number(m.num_turns) > 0) {
      const turns = messages.flatMap((message, i) => message.role === "user" ? [i] : []);
      messages.length = turns.at(-Number(m.num_turns)) ?? turns[0] ?? messages.length;
    }
  }
  return messages;
}
function claudeCode(list) {
  const main = list.filter((row) => !row.isSidechain);
  const at = new Map;
  main.forEach((row, i2) => {
    if (typeof row.uuid === "string" && !at.has(row.uuid))
      at.set(row.uuid, i2);
  });
  const turn = (row) => (row.type === "user" || row.type === "assistant") && isRecord(row.message);
  const before = (i2) => main.findLastIndex((row, j) => j < i2 && at.get(row.uuid) === j);
  const kept = new Set, blocks = new Set;
  let i = main.findLastIndex((row) => turn(row) && at.has(row.uuid));
  if (i < 0)
    return main;
  while (i >= 0) {
    const row = main[i];
    if (kept.has(row))
      fail("branch", "Invalid or cyclic conversation branch");
    kept.add(row);
    if (row.type === "assistant" && turn(row) && row.message.id)
      blocks.add(row.message.id);
    if (row.parentUuid == null && row.subtype !== "compact_boundary")
      break;
    i = at.get(row.parentUuid) ?? at.get(row.logicalParentUuid) ?? before(i);
  }
  return main.filter((row) => kept.has(row) || row.type === "assistant" && turn(row) && blocks.has(row.message.id));
}
function external(value, choice) {
  const list = Array.isArray(value) ? value : [value];
  if (!list.length || !list.every(isRecord))
    return;
  checkStructure(list);
  const messages = [];
  if (list.every((row) => isRecord(row.mapping) && ("current_node" in row))) {
    if (list.length > 1 && choice === undefined) {
      throw new ConversationChoice(list.map((row, i) => typeof row.title === "string" && row.title.trim() ? row.title : `Conversation ${i + 1}`));
    }
    const chat = list[choice ?? 0];
    if (!chat || !isRecord(chat.mapping))
      fail("choice", "Unknown conversation");
    const nodes = new Map;
    for (const [id, node] of Object.entries(chat.mapping))
      if (isRecord(node))
        nodes.set(id, node);
    for (const row of branch(nodes, chat.current_node, "parent")) {
      const m = row.message;
      if (!isRecord(m) || !isRecord(m.author) || !isRecord(m.content))
        continue;
      if (isRecord(m.metadata) && m.metadata.is_visually_hidden_from_conversation)
        continue;
      if (m.recipient && m.recipient !== "all")
        continue;
      if (["text", "multimodal_text"].includes(String(m.content.content_type)))
        add(messages, m.author.role, m.content.parts);
    }
    return converted("chatgpt", messages, chat.title);
  }
  const header = list.find((row) => row.type === "session");
  if (header && list.some((row) => row.type === "message")) {
    const entries = list.filter((row) => row.type !== "session" && row.type !== "title");
    const linked = entries.filter((row) => typeof row.id === "string" && ("parentId" in row));
    const rows = linked.length ? branch(new Map(linked.map((row) => [String(row.id), row])), linked.at(-1)?.id, "parentId") : entries;
    for (const row of rows) {
      if (row.type === "message" && isRecord(row.message))
        add(messages, row.message.role, row.message.content);
    }
    const title = (row) => row.type === "session_info" ? row.name : row.type === "title" || row.type === "title_change" ? row.title : undefined;
    const named = list.findLast((row) => {
      const name = title(row);
      return typeof name === "string" && name.trim();
    });
    return converted("omp", messages, named ? title(named) : header.title);
  }
  if (list.some((row) => row.type === "session_meta" || row.type === "response_item")) {
    return converted("codex", codex(list));
  }
  if (list.some((row) => (row.type === "user" || row.type === "assistant") && isRecord(row.message))) {
    for (const row of claudeCode(list)) {
      if (row.isMeta || !isRecord(row.message) || row.type !== row.message.role)
        continue;
      if (row.isCompactSummary && messages.length)
        continue;
      const { content } = row.message;
      if (typeof content === "string" && /^\s*<(?:local-command-(?:stdout|stderr|caveat)|bash-(?:stdout|stderr))>/.test(content))
        continue;
      add(messages, row.type, content);
    }
    return converted("claude-code", messages, list.findLast((row) => row.type === "custom-title")?.customTitle);
  }
}

// src/formats/detect.ts
import { extname } from "node:path";
function parseDocument(input, filename = "", choice) {
  const text = input.replace(/^\uFEFF/, "");
  if (!text.trim())
    fail("empty_input", "The transcript is empty");
  const extension = extname(filename).toLowerCase();
  if (extension === ".md" || extension === ".markdown" || extension !== ".json" && /^\s*#/.test(text)) {
    return { format: "markdown", data: parseTranscript(parseMarkdown(text)) };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const lines = text.split(/\r?\n/);
    if (extension !== ".jsonl" && !/^\s*\{[^\r\n]*\}\s*\n\s*\{/.test(text)) {
      fail("invalid_json", `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    value = lines.flatMap((line, i) => {
      if (!line.trim())
        return [];
      try {
        return [JSON.parse(line)];
      } catch {
        fail("invalid_json", `Invalid JSONL at line ${i + 1}`);
      }
    });
  }
  if (isRecord(value) && "format" in value)
    return { format: "transcript", data: parseTranscript(value) };
  if (isRecord(value) && "info" in value && "messages" in value)
    return { format: "native", data: parseNative(value) };
  if (isRecord(value) && Object.keys(value).length === 1 && isRecord(value.data) && "info" in value.data && "messages" in value.data) {
    return { format: "native", data: parseNative(value.data) };
  }
  return external(value, choice) ?? fail("unknown_format", "Expected OpenCode JSON, structured Markdown, Claude Code, Codex or Oh My Pi JSONL, or a ChatGPT export");
}

export { ImportError, fail, errorMessage, isRecord, errorTag, MAX_MESSAGES, checkStructure, parseTranscript, parseNative, parseMarkdown, ConversationChoice, parseDocument };

//# debugId=66A3396A698992F764756E2164756E21
