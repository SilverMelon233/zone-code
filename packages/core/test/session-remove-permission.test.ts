import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Agent } from "@zonecode/core/agent"
import { Bus } from "@zonecode/core/bus"
import { Config } from "@zonecode/core/config"
import { Database } from "@zonecode/core/database/database"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { Location } from "@zonecode/core/location"
import { Permission } from "@zonecode/core/permission"
import { PermissionSaved } from "@zonecode/core/permission/saved"
import { PluginHooks } from "@zonecode/core/plugin/hooks"
import { Project } from "@zonecode/core/project"
import { AbsolutePath } from "@zonecode/core/schema"
import { Session } from "@zonecode/core/session"
import { SessionExecution } from "@zonecode/core/session/execution"
import { SessionStore } from "@zonecode/core/session/store"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { location, localWorkspaceConnector } from "./fixture/location"
import { offlineModels } from "./fixture/models"
import { testEffect } from "./lib/effect"
import { globalProjectNode } from "./lib/project"
import { memoryWorkspaceNode, memoryWorkspaceProviderNode } from "./fixture/location"

// Permission is a location service, so this harness pins the whole graph to one Location,
// the way permission.test.ts does.
const current = Layer.succeed(
  Location.Service,
  Location.Service.of(location(Location.Ref.make({ zone: "test", directory: AbsolutePath.make("/home/test") }))),
)
const configTest = Config.testLayer()
const it = testEffect(
  Layer.merge(
    AppNodeBuilder.build(
      LayerNode.group([
        Database.node,
        Bus.node,
        SessionStore.node,
        PermissionSaved.node,
        Agent.node,
        PluginHooks.node,
        Permission.node,
        Session.node,
      ]),
      [
        Location.node.replace(current),
        Config.node.replace(configTest),
        Project.node.replace(globalProjectNode),
        SessionExecution.node.replace(SessionExecution.noopLayer),
        offlineModels, memoryWorkspaceNode, memoryWorkspaceProviderNode, localWorkspaceConnector ]),
    configTest,
  ),
)


describe("Session.remove", () => {
  it.effect("clears the session's pending permission requests", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const permission = yield* Permission.Service
      const agents = yield* Agent.Service
      yield* agents.transform((editor) =>
        editor.update(Agent.ID.make("test"), (agent) => {
          agent.permissions = []
        }),
      )
      const session = yield* sessions.create({ zone: "test", agent: Agent.ID.make("test") })

      // A standalone request, as POST /api/session/:id/permission creates: nothing awaits it.
      const asked = yield* permission.ask({
        sessionID: session.id,
        action: "shell",
        resources: ["echo hi"],
      })
      expect(asked.effect).toBe("ask")
      expect(yield* permission.forSession(session.id)).toHaveLength(1)

      yield* sessions.remove(session.id)
      const remaining = yield* Effect.gen(function* () {
        for (let i = 0; i < 100; i++) {
          const pending = yield* permission.forSession(session.id)
          if (pending.length === 0) return pending
          yield* Effect.yieldNow
        }
        return yield* permission.forSession(session.id)
      })
      expect(remaining).toEqual([])
    }),
  )
})
