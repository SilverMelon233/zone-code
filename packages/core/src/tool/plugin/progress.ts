export * as ProgressTool from "./progress.js"

import { ToolFailure } from "@zonecode/ai/effect"
import type { Context } from "@zonecode/plugin/effect/plugin"
import { Progress } from "@zonecode/schema/progress"
import { Agent } from "@zonecode/schema/agent"
import { Effect } from "effect"

const BUILD = Agent.ID.make("build")

export const name = "progress"

export const Input = Progress.ToolInput
export const Output = Progress.State

export const description = `Record this session's progress as a structured document. Every call replaces the whole document; send the full current state.

Use it when starting a multi-step task, after finishing a meaningful piece of work, and whenever you hit a blocker, make a decision, or change the plan. Keep items short and actionable, mark items in_progress when you start them and completed as soon as they are done, and keep next, blockers and decisions current.

Only the Build agent can update progress. In Plan mode, report your plan in your reply instead.`

export const summarize = (state: Progress.State) => {
  const count = (status: Progress.ItemStatus) => state.items.filter((item) => item.status === status).length
  const counts = [
    `${count("completed")}/${state.items.length} completed`,
    ...(["in_progress", "pending", "blocked", "cancelled"] as const).flatMap((status) =>
      count(status) ? [`${count(status)} ${status.replace("_", " ")}`] : [],
    ),
  ].join(", ")
  const active = state.items
    .filter((item) => item.status === "in_progress")
    .map((item) => JSON.stringify(item.content))
  return `Progress updated: ${counts}${active.length ? `. In progress: ${active.join(", ")}` : ""}`
}

export const Plugin = {
  id: "zonecode.tool.progress",
  effect: Effect.fn("ProgressTool.Plugin")(function* (ctx: Context) {
    yield* ctx.tool
      .transform((editor) => {
        editor.add({
          name,
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              if (context.agent !== BUILD)
                return yield* new ToolFailure({
                  message: "Only the Build agent can update progress. Report your plan in your reply instead.",
                })
              const state = yield* ctx.session.progress.put({ sessionID: context.sessionID, input })
              return {
                output: state,
                content: summarize(state),
                metadata: { progress: state },
              }
            }).pipe(Effect.mapError((error) => (error instanceof ToolFailure ? error : new ToolFailure({ message: "Unable to update progress", error })))),
        })
      })
      .pipe(Effect.orDie)
  }),
}
