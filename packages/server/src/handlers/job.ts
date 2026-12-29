import { Job } from "@zonecode/core/job"
import { Session } from "@zonecode/core/session"
import { SessionBackground } from "@zonecode/core/session/background"
import type { CancelQuery, ListQuery } from "@zonecode/protocol/groups/job"
import { Effect } from "effect"
import { missingSession } from "./session-error"

/** `job.*` in the `server.experimental` group. */
export const makeJob = Effect.gen(function* () {
  const jobs = yield* Job.Service
  const sessions = yield* Session.Service

  return {
    list: Effect.fn("JobHandler.list")(function* (query: ListQuery) {
      if (query.sessionID !== undefined) {
        yield* sessions.get(query.sessionID).pipe(Effect.catchTag("Session.NotFoundError", missingSession))
      }
      return {
        data: yield* SessionBackground.list(jobs, query),
      }
    }),
    cancel: Effect.fn("JobHandler.cancel")(function* (id: string, query: CancelQuery) {
      yield* jobs.cancel(id, { quiet: Boolean(query.quiet) })
    }),
  }
})
