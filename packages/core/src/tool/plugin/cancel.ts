export * as CancelTool from "./cancel.js"

import type { Context } from "@zonecode/plugin/effect/plugin"
import { Effect, Schema } from "effect"
import { Job } from "../../job.js"
import type { JobList } from "../../job/list.js"

export const name = "cancel"

export const Input = Schema.Struct({
  ids: Schema.Array(Schema.String)
    .check(Schema.isMinLength(1))
    .annotate({ description: "Ids of the background work to cancel." }),
})

const description = [
  "Cancel background work by the id from its <background-result> tag or the call that started it.",
  "A cancelled job sends no <background-result>; this call's result is the last word on it.",
].join(" ")

const lines = {
  cancelled: (id: string) => `Cancelled ${id}.`,
  finished: (id: string) => `${id} had already finished.`,
  missing: (id: string) => `No running background work with id ${id}.`,
}

export const Plugin = {
  id: "zonecode.tool.cancel",
  effect: Effect.fn("CancelTool.Plugin")(function* (ctx: Context) {
    const jobs = yield* Job.Service

    // Only the caller's own running work; another session's jobs read as missing.
    const cancelJob = Effect.fnUntraced(function* (job: JobList.Item) {
      const info = yield* jobs.cancel(job.id, { quiet: true })
      // It finished, started reporting or was cancelled by someone else first, so its <background-result> still follows.
      return info?.quiet ? ("cancelled" as const) : ("finished" as const)
    })

    yield* ctx.tool
      .transform((editor) => {
        editor.add({
          name,
          description,
          input: Input,
          output: Schema.String,
          execute: (input, context) =>
            Effect.gen(function* () {
              // Read per id: an earlier id's stop can take a while, and work finishes meanwhile.
              const outcome = Effect.fnUntraced(function* (id: string) {
                const job = (yield* jobs.backgroundJobs).find(
                  (job) => job.id === id && job.sessionID === context.sessionID && job.status === "running",
                )
                if (job) return yield* cancelJob(job)
                return "missing" as const
              })
              const output = yield* Effect.forEach([...new Set(input.ids)], (id) =>
                outcome(id).pipe(Effect.map((result) => lines[result](id))),
              )
              return { output: output.join("\n") }
            }),
        })
      })
      .pipe(Effect.orDie)
  }),
}
