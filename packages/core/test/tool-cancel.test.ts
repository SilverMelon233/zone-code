import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { Bus } from "@zonecode/core/bus"
import { Database } from "@zonecode/core/database/database"
import { Job } from "@zonecode/core/job"
import { CancelTool } from "@zonecode/core/tool/plugin/cancel"
import { SessionSchema } from "@zonecode/core/session/schema"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import type { Context as PluginContext } from "@zonecode/plugin/effect/plugin"
import { host } from "./plugin/host"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, Bus.node, Job.node])))

const register = (captured: { tool?: { execute: (input: unknown, context: unknown) => Effect.Effect<unknown> } }) =>
  Effect.gen(function* () {
    const context = host({
      tool: {
        transform: ((callback: (editor: { add: (tool: unknown) => void }) => void) =>
          Effect.sync(() => {
            callback({ add: (tool) => void (captured.tool = tool as never) })
            return { dispose: Effect.void }
          })) as unknown as PluginContext["tool"]["transform"],
        reload: () => Effect.void,
        list: () => Effect.succeed([]),
        hook: () => Effect.die("unused tool.hook"),
      },
    })
    yield* CancelTool.Plugin.effect(context as PluginContext)
  })

const runCancel = (
  captured: { tool?: { execute: (input: unknown, context: unknown) => Effect.Effect<unknown> } },
  sessionID: string,
  ids: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const jobs = yield* Job.Service
    yield* register(captured).pipe(Effect.provideService(Job.Service, jobs))
    if (!captured.tool) return yield* Effect.die("cancel tool was not registered")
    const result = (yield* captured.tool.execute({ ids: [...ids] }, { sessionID })) as { output: string }
    return result.output
  })

describe("CancelTool", () => {
  it.effect("cancels running background work owned by the calling session", () =>
    Effect.gen(function* () {
      const jobs = yield* Job.Service
      const job = yield* jobs.start({
        id: "sh_cancel",
        type: "shell",
        recovery: { kind: "shell", sessionID: SessionSchema.ID.make("ses_cancel_parent"), shellID: "sh_cancel", command: "serve" },
        background: true,
        run: Effect.never,
      })
      const captured: { tool?: { execute: (input: unknown, context: unknown) => Effect.Effect<unknown> } } = {}
      const output = yield* runCancel(captured, "ses_cancel_parent", [job.id])
      expect(output).toContain(`Cancelled ${job.id}`)
      expect(yield* jobs.get(job.id)).toBeUndefined()
      expect(yield* jobs.pendingBackground).toEqual([])
    }),
  )

  it.effect("reports missing work and work owned by another session", () =>
    Effect.gen(function* () {
      const jobs = yield* Job.Service
      const job = yield* jobs.start({
        id: "sh_other_session",
        type: "shell",
        recovery: { kind: "shell", sessionID: SessionSchema.ID.make("ses_other"), shellID: "sh_other_session", command: "serve" },
        background: true,
        run: Effect.never,
      })
      const captured: { tool?: { execute: (input: unknown, context: unknown) => Effect.Effect<unknown> } } = {}
      const output = yield* runCancel(captured, "ses_cancel_parent", [job.id, "sh_missing"])
      expect(output).toContain(`No running background work with id ${job.id}.`)
      expect(output).toContain("No running background work with id sh_missing.")
      expect((yield* jobs.get(job.id))?.status).toBe("running")
    }),
  )
})
