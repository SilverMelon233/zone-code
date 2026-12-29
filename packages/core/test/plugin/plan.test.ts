import { describe, expect } from "bun:test"
import { ToolFailure } from "@zonecode/ai/effect"
import { Effect, Types } from "effect"
import type { ToolHooks } from "@zonecode/plugin/effect/tool"
import { Agent } from "@zonecode/core/agent"
import { Environment } from "@zonecode/core/environment/index"
import { PlanPlugin } from "@zonecode/core/plugin/plan"
import { Permission } from "@zonecode/core/permission"
import { Session } from "@zonecode/core/session"
import { SessionMessage } from "@zonecode/core/session/message"
import { Tool } from "@zonecode/schema/tool"
import { it } from "../lib/effect"
import { host } from "./host"

const sessionID = Session.ID.make("ses_plan_test")
const plan = Agent.ID.make("plan")

/** Runs the plan plugin against stubbed domains, capturing the plan agent and the tool hook. */
const run = Effect.fnUntraced(function* () {
  let toolHook: ((input: ToolHooks["execute.after"]) => Effect.Effect<void>) | undefined
  const defaults = Agent.Info.default(plan)
  const planAgent: Types.DeepMutable<Agent.Info> = {
    ...defaults,
    permissions: [...defaults.permissions],
  }
  const driver = Environment.makeMemoryDriver()
  yield* PlanPlugin.Plugin.effect(
    host({
      agent: {
        get: () => Effect.die("unused agent.get"),
        list: () => Effect.die("unused agent.list"),
        reload: () => Effect.die("unused agent.reload"),
        transform: (callback) => {
          callback({
            list: () => [planAgent],
            get: (id) => (id === plan ? planAgent : undefined),
            default: () => {},
            update: (id, update) => {
              if (id === plan) update(planAgent)
            },
            remove: () => {},
          })
          return Effect.succeed({ dispose: Effect.void })
        },
      },
      tool: {
        transform: () => Effect.die("unused tool.transform"),
        reload: () => Effect.die("unused tool.reload"),
        list: () => Effect.die("unused tool.list"),
        hook: (name, callback) => {
          if (name === "execute.after") {
            // Hook names and callbacks are correlated, but TypeScript does not narrow this generic registration API.
            // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
            toolHook = callback as unknown as (input: ToolHooks["execute.after"]) => Effect.Effect<void>
          }
          return Effect.succeed({ dispose: Effect.void })
        },
      },
    }),
  ).pipe(Effect.provideService(Environment.Service, Environment.make(Environment.localID, driver)))
  if (!toolHook) return yield* Effect.die("plan plugin did not register a tool hook")
  return { toolHook, planAgent }
})

type ToolErrorEvent = Extract<ToolHooks["execute.after"], { readonly status: "error" }>

const toolError = (tool: "edit" | "write" | "patch", error: Tool.Error): ToolErrorEvent => ({
  tool,
  input: {},
  sessionID,
  agent: plan,
  messageID: SessionMessage.ID.make("msg_plan_tool"),
  id: Tool.CallID.make("call_plan_tool"),
  status: "error",
  error,
})

describe("plan plugin instructions", () => {
  it.effect("tells the plan agent files are read-only and to reply with the complete plan", () =>
    Effect.gen(function* () {
      const { planAgent } = yield* run()
      expect(planAgent.system).toBeUndefined()
      const instructions = planAgent.instructions
      if (typeof instructions !== "object") return yield* Effect.die("expected selected and unselected instructions")
      expect(instructions.selected).toContain("You are in Plan mode")
      expect(instructions.selected).toContain("Landlock")
      expect(instructions.selected).toContain("cannot create, modify, or delete any files")
      expect(instructions.selected).toContain("write the complete plan directly in your reply to the user")
      expect(instructions.unselected).toContain("You are no longer the Plan agent, so you are NO LONGER in Plan mode")
    }),
  )
})

describe("plan plugin mutations", () => {
  it.effect("denies edits everywhere", () =>
    Effect.gen(function* () {
      const { planAgent } = yield* run()
      expect(Permission.evaluate("edit", "/workspace/source.ts", planAgent.permissions).effect).toBe("deny")
      expect(Permission.evaluate("edit", "source.ts", planAgent.permissions).effect).toBe("deny")
      expect(Permission.evaluate("edit", ".zonecode/plan/work.md", planAgent.permissions).effect).toBe("deny")
    }),
  )

  it.effect("rewrites blocked mutation failures for Plan mode", () =>
    Effect.gen(function* () {
      const { toolHook } = yield* run()
      for (const tool of ["edit", "write", "patch"] as const) {
        const event = toolError(
          tool,
          new ToolFailure({
            message: "Unable to modify file",
            error: new Permission.BlockedError({
              rules: [],
              permission: "edit",
              resources: ["source.ts"],
            }),
          }),
        )
        yield* toolHook(event)
        expect(event.error.message).toContain("Plan mode")
        expect(event.error.message).toContain("Landlock")
      }
    }),
  )

  it.effect("preserves mutation failures unrelated to permissions", () =>
    Effect.gen(function* () {
      const { toolHook } = yield* run()
      const error = new ToolFailure({ message: "oldString was not found" })
      const event = toolError("edit", error)
      yield* toolHook(event)
      expect(event.error).toBe(error)
    }),
  )
})
