import { describe, expect } from "bun:test"
import { Effect } from "effect"
import path from "path"
import { Bus } from "@zonecode/core/bus"
import { Database } from "@zonecode/core/database/database"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { Watcher } from "@zonecode/core/filesystem/watcher"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { Session } from "@zonecode/core/session"
import { SessionExecution } from "@zonecode/core/session/execution"
import { SessionProjector } from "@zonecode/core/session/projector"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { Global } from "@zonecode/util/global"
import { tempGlobalLayer } from "./fixture/global"
import { offlineModels } from "./fixture/models"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { memoryWorkspaceNode, memoryWorkspaceProviderNode, localWorkspaceConnector } from "./fixture/location"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, SessionProjector.node, Session.node, LocationServiceMap.node]),
    [
      Global.node.replace(tempGlobalLayer),
      offlineModels,
      Watcher.node.replace(Watcher.configured({ enabled: false })),
      SessionExecution.node.replace(SessionExecution.noopLayer), memoryWorkspaceNode, memoryWorkspaceProviderNode, localWorkspaceConnector ]),
)

describe("Session activation", () => {
  it.live("admits prompts and commands from a cold Location", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, "README.md"), "# Zone"))
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ zone: "test" })
      const admitted = yield* sessions.prompt({ sessionID: session.id, text: "Original", resume: false })
      expect(admitted.payload.text).toBe("Original")
    }),
  )
})
