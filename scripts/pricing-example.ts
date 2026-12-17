import { parseNative } from "../src/formats/native"
import { zeroUsage } from "../src/transfer"

// Synthetic OpenCode export for the walkthrough. No real project or provider.
const script = [
  "Help me build a pricing page for Orbit.",
  "Which plans should appear?",
  "Free and Pro. Highlight Pro.",
  "I'll put the Pro plan first.",
  "Use monthly billing.",
  "I'll label the prices per month.",
  "Check the price list before writing copy.",
  "Which price should I use?",
  "Use the beta price.",
  null,
  "I found the Pro plan. What should the button say?",
  "Start a free trial.",
  "I'll use that on the Pro card.",
  "Include a link to compare features.",
  "I'll link to the comparison table below.",
  "Add a section for common questions.",
  "Which questions should it cover?",
  "Cancellations and payment methods.",
  "I'll add both under the plan cards.",
  "Let people know they can cancel anytime.",
  "I'll put that beside the trial button.",
  "Use a dark background.",
  "I'll check contrast for both cards.",
  "Stack the cards on mobile.",
  "Pro first, then Free on small screens.",
  "Keep the headings short.",
  "I'll use one line per heading.",
  "Add a language switcher.",
  "Which language should I add?",
  "Add a Spanish version.",
]
const start = 1790000000000
const messages = script.map((text, i) => {
  const created = start + i * 10000
  const id = `msg_orbit${String(i + 1).padStart(3, "0")}`
  if (i < 9 ? i % 2 === 0 : i % 2 === 1 && text !== null) return { id, type: "user", text, time: { created } }
  return {
    id, type: "assistant", agent: "build", model: { providerID: "example", id: "demo" },
    time: { created, completed: created + 900 }, finish: text ? "stop" : "tool-calls",
    content: text ? [{ type: "text", text }] : [{
      type: "tool", name: "read", id: "call_pricing", time: { created, completed: created + 600 },
      state: { status: "completed", input: { filePath: "pricing.md" }, content: [{ type: "text", text: "Pro: $19 / month" }] },
    }],
  }
})
const data = parseNative({
  info: {
    id: "ses_orbit", title: "Orbit pricing page", projectID: "orbit", location: { directory: "/work/orbit" },
    time: { created: start, updated: start + 300000 }, cost: 0, tokens: zeroUsage(),
  },
  messages,
})
await Bun.write("examples/pricing.json", JSON.stringify(data, null, 2) + "\n")
