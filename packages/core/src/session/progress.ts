export * as SessionProgress from "./progress.js"

import { Progress } from "@zonecode/schema/progress"
import { Agent } from "@zonecode/schema/agent"
import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import { DateTime } from "effect"
import { and, desc, eq, sql } from "drizzle-orm"
import { makeGlobalNode } from "@zonecode/util/effect/app-node"
import { Database } from "../database/database.js"
import { KV } from "../kv.js"
import { InstructionEntry } from "./instruction-entry.js"
import { InstructionEntry as InstructionEntrySchema } from "@zonecode/schema/instruction-entry"
import { SessionHistory } from "./history.js"
import { SessionMessageTable } from "./message-table.js"
import { SessionSchema } from "./schema.js"

/** A progress update is required after this many settled non-progress tool calls since the last update. */
export const TOOL_CALL_THRESHOLD = 20
export const MAX_FORCED_ATTEMPTS = 3
const PREFIX = "session:"

export const PROGRESS_KEY = "progress"

const Meta = Schema.Struct({
  /** Tool calls already accounted for by the last check, so a blocked state does not re-force immediately. */
  toolCalls: Schema.Number,
  compactionSeq: Schema.Number,
  attempts: Schema.Number,
})
type Meta = typeof Meta.Type
const decodeMeta = Schema.decodeUnknownOption(Meta)
const decodeState = (value: unknown) => Option.getOrUndefined(Progress.decodeState(value))
const decodeInput = (value: unknown) => Option.getOrUndefined(Progress.decodeInput(value))

export type Decision =
  | { readonly _tag: "none" }
  | { readonly _tag: "force"; readonly reason: "tools" | "compaction" }
  | { readonly _tag: "blocked"; readonly message: string }

const build = (input: Progress.Input, updatedAt: number): Progress.State => ({
  version: 1,
  objective: input.objective,
  goal: input.goal,
  items: input.items,
  next: input.next,
  blockers: input.blockers,
  decisions: input.decisions,
  updatedAt,
})

export interface Interface {
  readonly read: (sessionID: SessionSchema.ID) => Effect.Effect<Progress.State | undefined>
  /** Validates and writes the whole progress document, resets the forced-update counters. */
  readonly put: (sessionID: SessionSchema.ID, input: Progress.Input) => Effect.Effect<Progress.State, InstructionEntrySchema.ValueTooLargeError>
  readonly decide: (input: {
    readonly sessionID: SessionSchema.ID
    readonly agent: Agent.ID
  }) => Effect.Effect<Decision>
  /** Rewrites the stored progress after a committed revert to the last progress before the new tip. */
  readonly reconcileRevert: (sessionID: SessionSchema.ID) => Effect.Effect<void>
  readonly clear: (sessionID: SessionSchema.ID) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@zonecode/SessionProgress") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const db = (yield* Database.Service).db
    const kv = yield* KV.Service
    const entries = yield* InstructionEntry.Service

    const readMeta = Effect.fnUntraced(function* (sessionID: SessionSchema.ID) {
      const value = yield* kv.get(PREFIX + sessionID)
      if (value === undefined) return undefined
      return Option.getOrUndefined(decodeMeta(value))
    })
    const writeMeta = (sessionID: SessionSchema.ID, meta: Meta) => kv.set(PREFIX + sessionID, meta)

    const latestCompaction = Effect.fnUntraced(function* (sessionID: SessionSchema.ID) {
      const row = yield* db
        .select({ seq: SessionMessageTable.seq })
        .from(SessionMessageTable)
        .where(
          and(
            eq(SessionMessageTable.session_id, sessionID),
            eq(SessionMessageTable.type, "compaction"),
            sql`json_extract(${SessionMessageTable.data}, '$.status') = 'completed'`,
          ),
        )
        .orderBy(desc(SessionMessageTable.seq))
        .limit(1)
        .get()
        .pipe(Effect.orDie)
      return row?.seq ?? 0
    })

    const read = Effect.fn("SessionProgress.read")(function* (sessionID: SessionSchema.ID) {
      const list = yield* entries.list(sessionID)
      const entry = list.find((item) => item.key === PROGRESS_KEY)
      if (!entry) return undefined
      return decodeState(entry.value)
    })

    const putState = Effect.fnUntraced(function* (sessionID: SessionSchema.ID, state: Progress.State) {
      yield* entries.put({ sessionID, key: PROGRESS_KEY, value: state })
    })
    const putStateOrDie = (sessionID: SessionSchema.ID, state: Progress.State) =>
      putState(sessionID, state).pipe(Effect.orDie)

    const put = Effect.fn("SessionProgress.put")(function* (sessionID: SessionSchema.ID, input: Progress.Input) {
      const updatedAt = yield* Clock.currentTimeMillis
      const state = build(input, updatedAt)
      yield* putState(sessionID, state)
      const compactionSeq = yield* latestCompaction(sessionID)
      yield* writeMeta(sessionID, { toolCalls: 0, compactionSeq, attempts: 0 })
      return state
    })

    const autoBlock = Effect.fnUntraced(function* (sessionID: SessionSchema.ID) {
      const current = yield* read(sessionID)
      const now = yield* Clock.currentTimeMillis
      const message = "The model did not call the progress tool after repeated forced updates."
      const base: Progress.Input = current
        ? {
            objective: current.objective,
            goal: current.goal,
            items: current.items,
            next: current.next,
            blockers: current.blockers,
            decisions: current.decisions,
          }
        : { objective: "", goal: "", items: [], next: [], blockers: [], decisions: [] }
      const state = build(
        {
          ...base,
          blockers: base.blockers.includes(message) ? base.blockers : [...base.blockers, message],
        },
        now,
      )
      yield* putStateOrDie(sessionID, state)
      const compactionSeq = yield* latestCompaction(sessionID)
      const toolCalls = yield* toolCallsSinceProgress(sessionID)
      yield* writeMeta(sessionID, { toolCalls, compactionSeq, attempts: 0 })
      return state
    })

    /** Settled non-progress tool calls in the live transcript since the last completed progress call. */
    const toolCallsSinceProgress = Effect.fnUntraced(function* (sessionID: SessionSchema.ID) {
      const messages = yield* SessionHistory.load(db, sessionID, "local").pipe(Effect.orDie)
      let count = 0
      for (const message of messages) {
        if (message.type !== "assistant") continue
        for (const part of message.content) {
          if (part.type !== "tool") continue
          if (part.name === PROGRESS_KEY) {
            if (part.state.status === "completed") count = 0
            continue
          }
          if (part.state.status === "completed" || part.state.status === "error") count++
        }
      }
      return count
    })

    const decide = Effect.fn("SessionProgress.decide")(function* (input: {
      readonly sessionID: SessionSchema.ID
      readonly agent: Agent.ID
    }) {
      if (input.agent !== Agent.ID.make("build")) return { _tag: "none" } as const
      const compactionSeq = yield* latestCompaction(input.sessionID)
      const toolCalls = yield* toolCallsSinceProgress(input.sessionID)
      const stored = yield* readMeta(input.sessionID)
      // The first check takes the existing history as the baseline; only new work forces an update.
      if (stored === undefined) {
        yield* writeMeta(input.sessionID, { toolCalls, compactionSeq, attempts: 0 })
        return { _tag: "none" } as const
      }
      const meta = stored
      const toolTrigger = toolCalls - meta.toolCalls >= TOOL_CALL_THRESHOLD
      const compactionTrigger = compactionSeq > meta.compactionSeq
      if (!toolTrigger && !compactionTrigger) return { _tag: "none" } as const
      if (meta.attempts >= MAX_FORCED_ATTEMPTS) {
        yield* autoBlock(input.sessionID)
        return {
          _tag: "blocked",
          message: "The model did not call the progress tool after repeated forced updates.",
        } as const
      }
      // Keep the baseline so the same backlog keeps forcing until progress is called or the retry limit is hit.
      yield* writeMeta(input.sessionID, { ...meta, attempts: meta.attempts + 1 })
      return { _tag: "force", reason: toolTrigger ? "tools" : "compaction" } as const
    })

    const reconcileRevert = Effect.fn("SessionProgress.reconcileRevert")(function* (sessionID: SessionSchema.ID) {
      const messages = yield* SessionHistory.load(db, sessionID, "local").pipe(Effect.orDie)
      let restored: Progress.State | undefined
      for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i]
        if (message.type !== "assistant") continue
        for (let j = message.content.length - 1; j >= 0; j--) {
          const part = message.content[j]
          if (part.type !== "tool" || part.name !== PROGRESS_KEY || part.state.status !== "completed") continue
          const fromMetadata = decodeState(part.state.metadata?.progress)
          if (fromMetadata) {
            restored = fromMetadata
            break
          }
          const fromInput = decodeInput(part.state.input)
          if (fromInput) {
            restored = build(fromInput, DateTime.toEpochMillis(message.time.completed ?? message.time.created))
            break
          }
        }
        if (restored) break
      }
      if (restored) yield* putStateOrDie(sessionID, restored)
      else yield* entries.remove({ sessionID, key: PROGRESS_KEY })
      const compactionSeq = yield* latestCompaction(sessionID)
      yield* writeMeta(sessionID, { toolCalls: 0, compactionSeq, attempts: 0 })
    })

    const clear = Effect.fn("SessionProgress.clear")(function* (sessionID: SessionSchema.ID) {
      yield* entries.remove({ sessionID, key: PROGRESS_KEY })
      yield* kv.remove(PREFIX + sessionID)
    })

    return Service.of({ read, put, decide, reconcileRevert, clear })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [Database.node, KV.node, InstructionEntry.node],
})
