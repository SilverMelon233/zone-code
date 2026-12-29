export * as ProgressPlugin from "./progress.js"

import { define } from "@zonecode/plugin/effect/plugin"
import { Effect, Stream } from "effect"

/**
 * Rebuilds the stored progress snapshot when a revert commits, so the model context matches the surviving
 * transcript. The revert event is durable and replayed on restart; this listener is live-only.
 */
export const Plugin = define({
  id: "zonecode.progress",
  effect: Effect.fn("ProgressPlugin")(function* (ctx) {
    yield* ctx.event
      .subscribe({ types: ["session.revert.committed"] })
      .pipe(
        Stream.runForEach((event) =>
          ctx.session.progress
            .reconcile({ sessionID: event.data.sessionID })
            .pipe(Effect.catchCause((cause) => Effect.logWarning("failed to reconcile progress", { cause }))),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )
  }),
})
