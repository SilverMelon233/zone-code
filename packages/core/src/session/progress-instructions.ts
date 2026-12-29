export * as SessionProgressInstructions from "./progress-instructions.js"

import { Progress } from "@zonecode/schema/progress"
import { Effect, Option, Schema } from "effect"
import { Instructions } from "../instructions/index.js"
import { InstructionEntry } from "./instruction-entry.js"
import type { SessionSchema } from "./schema.js"

const key = Instructions.Key.make("api/progress")

const render = (value: Progress.State | null) => {
  if (value === null) return EMPTY_TEMPLATE
  const list = (items: ReadonlyArray<string>) => (items.length === 0 ? "- (none)" : items.map((item) => `- ${item}`).join("\n"))
  const items =
    value.items.length === 0
      ? "- (none)"
      : value.items
          .map((item) => {
            const note = item.note ? ` — ${item.note}` : ""
            return `- [${item.status}] (${item.id}) ${item.content}${note}`
          })
          .join("\n")
  return [
    "<context key=\"progress\">",
    `Objective: ${value.objective || "(none)"}`,
    `Goal: ${value.goal || "(none)"}`,
    "Items:",
    items,
    "Next:",
    list(value.next),
    "Blockers:",
    list(value.blockers),
    "Decisions:",
    list(value.decisions),
    `Updated: ${new Date(value.updatedAt).toISOString()}`,
    "</context>",
  ].join("\n")
}

const EMPTY_TEMPLATE = [
  "<context key=\"progress\">",
  "No progress has been recorded yet for this session.",
  "In Build mode, use the `progress` tool to record your objective, goal, the full list of work items with their status, next steps, blockers and decisions.",
  "</context>",
].join("\n")

export const source = (sessionID: SessionSchema.ID, entries: InstructionEntry.Interface) =>
  Instructions.make<Progress.State | null>({
    key,
    codec: Schema.toCodecJson(Schema.Union([Progress.State, Schema.Null])),
    read: entries.list(sessionID).pipe(
      Effect.map((list) => {
        const entry = list.find((item) => item.key === "progress")
        if (!entry) return null
        const decoded = Schema.decodeUnknownOption(Progress.State)(entry.value)
        return Option.getOrUndefined(decoded) ?? null
      }),
    ),
    render: {
      initial: render,
      changed: (_previous, value) => render(value),
      removed: () => "The session progress no longer applies. Disregard it.",
    },
  })
