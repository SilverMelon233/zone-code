export * as Progress from "./progress.js"

import { Schema } from "effect"
import { optional } from "./schema.js"

export const ItemStatus = Schema.Literals(["pending", "in_progress", "completed", "blocked", "cancelled"])
export type ItemStatus = typeof ItemStatus.Type

export const Item = Schema.Struct({
  id: Schema.String.annotate({ description: "Stable identifier for this item, such as p1." }),
  content: Schema.String.annotate({ description: "What the item is." }),
  status: ItemStatus.annotate({
    description: "One of pending, in_progress, completed, blocked, cancelled.",
  }),
  note: optional(Schema.String).annotate({ description: "Optional short note about this item." }),
})
export type Item = typeof Item.Type

/** The fields the model supplies. The server owns `version` and `updatedAt`. */
export const Input = Schema.Struct({
  objective: Schema.String.annotate({ description: "The overall objective of the work." }),
  goal: Schema.String.annotate({ description: "The concrete goal of the current work." }),
  items: Schema.Array(Item).annotate({ description: "The full, ordered list of work items. Replaces the previous list." }),
  next: Schema.Array(Schema.String).annotate({ description: "Next steps, in order." }),
  blockers: Schema.Array(Schema.String).annotate({ description: "Current blockers. Empty when there are none." }),
  decisions: Schema.Array(Schema.String).annotate({ description: "Decisions made so far, with their reasons." }),
})
export type Input = typeof Input.Type

/** The fixed progress JSON stored per session (in `instruction_entry` under key `progress`). */
export const State = Schema.Struct({
  version: Schema.Literal(1),
  objective: Schema.String,
  goal: Schema.String,
  items: Schema.Array(Item),
  next: Schema.Array(Schema.String),
  blockers: Schema.Array(Schema.String),
  decisions: Schema.Array(Schema.String),
  updatedAt: Schema.Number.annotate({ description: "Server-assigned update time in Unix milliseconds." }),
}).annotate({ identifier: "Progress.State" })
export type State = typeof State.Type

export const empty = (updatedAt: number): State => ({
  version: 1,
  objective: "",
  goal: "",
  items: [],
  next: [],
  blockers: [],
  decisions: [],
  updatedAt,
})

const strict = { onExcessProperty: "error" } as const

export const decodeInput = (value: unknown) => Schema.decodeUnknownOption(Input, strict)(value)
export const decodeState = (value: unknown) => Schema.decodeUnknownOption(State, strict)(value)

const strictInput = Schema.toStandardSchemaV1(Input, { parseOptions: strict })

/**
 * Tool input schema for `progress`: validates with `onExcessProperty: "error"` so unknown keys are rejected
 * instead of silently stripped, and advertises the same closed object to models.
 */
export const ToolInput = {
  "~standard": {
    ...strictInput["~standard"],
    jsonSchema: {
      input: () => Schema.toJsonSchemaDocument(Input, strict).schema,
      output: () => Schema.toJsonSchemaDocument(Input, strict).schema,
    },
  },
}
