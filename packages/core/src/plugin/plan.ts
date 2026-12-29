export * as PlanPlugin from "./plan.js"

import { ToolFailure } from "@zonecode/ai/effect"
import { define } from "@zonecode/plugin/effect/plugin"
import { Agent } from "@zonecode/schema/agent"
import { Effect } from "effect"
import { Permission } from "../permission.js"

const plan = Agent.ID.make("plan")

const selected = `You are in Plan mode. All files are protected by Landlock: you cannot create, modify, or delete any files, and you cannot change permissions or owners. Do not ask a subagent to modify files either.

Explore and gather enough information first. Once you have everything you need, write the complete plan directly in your reply to the user.

You remain in Plan mode until the user switches agents. If the user asks you to implement changes, do not do so. Tell them they need to switch agents.`

const unselected = `You are no longer the Plan agent, so you are NO LONGER in Plan mode. The previous Plan restrictions no longer apply. Any Plan mode instructions from earlier in this conversation are no longer active.`

export const Plugin = define({
  id: "zonecode.plan",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.agent.transform((editor) => {
      editor.update(plan, (item) => {
        item.name = Agent.Name.make("Plan")
        item.description = "Read-only agent for exploring the codebase and planning work before implementation."
        item.mode = "primary"
        item.instructions = { selected, unselected }
        item.permissions.push({ action: "question", resource: "*", effect: "allow" })
        item.permissions.push({ action: "edit", resource: "*", effect: "deny" })
      })
    })

    yield* ctx.tool.hook("execute.after", (event) => {
      if (event.agent !== plan) return Effect.void
      if (event.status !== "error") return Effect.void
      if (event.tool !== "edit" && event.tool !== "write" && event.tool !== "patch") return Effect.void
      if (!(event.error.error instanceof Permission.BlockedError)) return Effect.void
      event.error = new ToolFailure({
        message: `Cannot use ${event.tool} in Plan mode: all files are read-only and protected by Landlock.`,
      })
      return Effect.void
    })
  }),
})
