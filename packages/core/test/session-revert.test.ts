import { $ } from "bun"
import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { Agent } from "@zonecode/core/agent"
import { Layer } from "effect"
import { Bus } from "@zonecode/core/bus"
import { Database } from "@zonecode/core/database/database"
import { Job } from "@zonecode/core/job"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { Model } from "@zonecode/core/model"
import { Plugin } from "@zonecode/core/plugin"
import { Provider } from "@zonecode/core/provider"
import { Session } from "@zonecode/core/session"
import { SessionEvent } from "@zonecode/core/session/event"
import { SessionExecution } from "@zonecode/core/session/execution"
import { SessionInbox } from "@zonecode/core/session/inbox"
import { SessionMessage } from "@zonecode/core/session/message"
import { SessionProjector } from "@zonecode/core/session/projector"
import { Snapshot } from "@zonecode/core/snapshot"
import { Money } from "@zonecode/schema/money"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { Global } from "@zonecode/util/global"
import { initGit } from "./fixture/git"
import { tempGlobalLayer } from "./fixture/global"
import { offlineModels } from "./fixture/models"
import { localWorkspaceConnector } from "./fixture/location"
import { Environment } from "@zonecode/core/environment/index"
import { makeLocationNode } from "@zonecode/util/effect/app-node"
import { ChildProcessSpawner } from "effect/process"
import { CrossSpawnSpawner } from "@zonecode/util/cross-spawn-spawner"
import { testEffect } from "./lib/effect"
import { memoryWorkspaceNode, memoryWorkspaceProviderNode } from "./fixture/location"

const localEnvironment = Environment.node.replace(
  makeLocationNode({
    service: Environment.Service,
    layer: Layer.effect(
      Environment.Service,
      Effect.map(ChildProcessSpawner.ChildProcessSpawner, (spawner) => Environment.local(spawner)),
    ),
    deps: [CrossSpawnSpawner.node],
  }),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      Job.node,
      SessionProjector.node,
      SessionInbox.node,
      Session.node,
      LocationServiceMap.node,
    ]),
    [
      Bus.node.replace(Bus.configured({ persist: true })),
      Global.node.replace(tempGlobalLayer),
      SessionExecution.node.replace(SessionExecution.noopLayer),
      offlineModels,
      localWorkspaceConnector,
      localEnvironment, memoryWorkspaceNode, memoryWorkspaceProviderNode ]),
)

describe("Session.revert files", () => {
  it.live(
    "undoes and restores a file rename without losing either path",
    () =>
      Effect.gen(function* () {
        const directory = "/home/revertest"
        const original = path.join(directory, "old name.txt")
        const renamed = path.join(directory, "new name.txt")
        yield* Effect.promise(async () => {
          await fs.mkdir(directory, { recursive: true })
          await Bun.write(original, "Preserve this content.\n")
          await Bun.write(path.join(directory, "unrelated.txt"), "Unrelated content.\n")
          await $`git init -q`.cwd(directory).quiet()
          await $`git -c core.fsmonitor=false add .`.cwd(directory).quiet()
        })

        const session = yield* Session.Service
        const database = yield* Database.Service
        const bus = yield* Bus.Service
        const created = yield* session.create({ zone: "revertest" })
        const prompt = yield* session.prompt({ sessionID: created.id, text: "Rename the file", resume: false })
        yield* SessionInbox.promote(database.db, bus, created.id, "steer")

        yield* Effect.gen(function* () {
          const plugins = yield* Plugin.Service
          yield* plugins.awaitActivation
          const snapshot = yield* Snapshot.Service
          const before = yield* snapshot.capture()
          if (!before) throw new Error("Initial snapshot missing")
          const assistantMessageID = SessionMessage.ID.create()
          yield* bus.publish(SessionEvent.Step.Started, {
            sessionID: created.id,
            assistantMessageID,
            agent: Agent.defaultID,
            model: { id: Model.ID.make("test-model"), providerID: Provider.ID.make("test-provider") },
            snapshot: before,
            started: 0,
          })
          yield* Effect.promise(() => fs.rename(original, renamed))
          const after = yield* snapshot.capture()
          if (!after) throw new Error("Renamed snapshot missing")
          yield* bus.publish(SessionEvent.Step.Ended, {
            sessionID: created.id,
            assistantMessageID,
            finish: "stop",
            cost: Money.USD.zero,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            snapshot: after,
            files: yield* snapshot.files({ from: before, to: after }),
          })

          yield* Effect.promise(() => Bun.write(path.join(directory, "unrelated.txt"), "Keep this later edit.\n"))
          const reverted = yield* session.revert.stage({ sessionID: created.id, messageID: prompt.id })
          expect({
            original: yield* Effect.promise(() => Bun.file(original).exists()),
            renamed: yield* Effect.promise(() => Bun.file(renamed).exists()),
          }).toEqual({ original: true, renamed: false })
          expect(yield* Effect.promise(() => Bun.file(original).text())).toBe("Preserve this content.\n")
          expect(reverted.files?.map((file) => [file.file, file.status])).toEqual([
            ["new name.txt", "deleted"],
            ["old name.txt", "added"],
          ])
          expect(yield* Effect.promise(() => Bun.file(path.join(directory, "unrelated.txt")).text())).toBe(
            "Keep this later edit.\n",
          )

          yield* session.revert.clear(created.id)
          expect(yield* Effect.promise(() => Bun.file(original).exists())).toBe(false)
          expect(yield* Effect.promise(() => Bun.file(renamed).text())).toBe("Preserve this content.\n")
          expect(yield* Effect.promise(() => Bun.file(path.join(directory, "unrelated.txt")).text())).toBe(
            "Keep this later edit.\n",
          )
          expect((yield* session.get(created.id)).revert).toBeUndefined()
        }).pipe(Effect.provide(LocationServiceMap.Service.get(created.zone)))
      }),
    // Real Location/plugin startup and Git snapshots can exceed five seconds under CI load.
    { timeout: 15_000 },
  )

  it.live("preserves edits made after staging files: false when later staging and clearing a file revert", () =>
    Effect.gen(function* () {
      const directory = "/home/reverttwo"
      const tracked = path.join(directory, "tracked.txt")
      yield* Effect.promise(async () => {
        await fs.mkdir(directory, { recursive: true })
        await initGit(directory)
        await Bun.write(tracked, "Original content.\n")
        await $`git -c core.fsmonitor=false add .`.cwd(directory).quiet()
      })

      const session = yield* Session.Service
      const database = yield* Database.Service
      const bus = yield* Bus.Service
      const created = yield* session.create({ zone: "reverttwo" })
      const prompt = yield* session.prompt({ sessionID: created.id, text: "Edit the file", resume: false })
      yield* SessionInbox.promote(database.db, bus, created.id, "steer")

      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        yield* plugins.awaitActivation
        const snapshot = yield* Snapshot.Service
        const before = yield* snapshot.capture()
        if (!before) throw new Error("Initial snapshot missing")
        const assistantMessageID = SessionMessage.ID.create()
        yield* bus.publish(SessionEvent.Step.Started, {
          sessionID: created.id,
          assistantMessageID,
          agent: Agent.defaultID,
          model: { id: Model.ID.make("test-model"), providerID: Provider.ID.make("test-provider") },
          snapshot: before,
          started: 0,
        })
        yield* Effect.promise(() => Bun.write(tracked, "Assistant edit.\n"))
        const after = yield* snapshot.capture()
        if (!after) throw new Error("Edited snapshot missing")
        yield* bus.publish(SessionEvent.Step.Ended, {
          sessionID: created.id,
          assistantMessageID,
          finish: "stop",
          cost: Money.USD.zero,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          snapshot: after,
          files: yield* snapshot.files({ from: before, to: after }),
        })

        const metadataOnly = yield* session.revert.stage({
          sessionID: created.id,
          messageID: prompt.id,
          files: false,
        })
        expect(metadataOnly.snapshot).toBeUndefined()
        expect(metadataOnly.files).toEqual([])
        expect(yield* Effect.promise(() => Bun.file(tracked).text())).toBe("Assistant edit.\n")

        yield* Effect.promise(() => Bun.write(tracked, "User edit after files:false.\n"))
        const withFiles = yield* session.revert.stage({ sessionID: created.id, messageID: prompt.id })
        expect(withFiles.snapshot).toBeDefined()
        expect(yield* Effect.promise(() => Bun.file(tracked).text())).toBe("Original content.\n")

        yield* session.revert.clear(created.id)
        expect(yield* Effect.promise(() => Bun.file(tracked).text())).toBe("User edit after files:false.\n")
        expect((yield* session.get(created.id)).revert).toBeUndefined()
      }).pipe(Effect.provide(LocationServiceMap.Service.get(created.zone)))
    }),
  )

})
