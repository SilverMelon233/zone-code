import { $ } from "bun"
import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Bus } from "@zonecode/core/bus"
import { Config } from "@zonecode/core/config"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { Location } from "@zonecode/core/location"
import { Plugin } from "@zonecode/core/plugin"
import { PluginHost } from "@zonecode/core/plugin/host"
import { AbsolutePath } from "@zonecode/core/schema"
import { Snapshot } from "@zonecode/core/snapshot"
import { ConfigObservers } from "@zonecode/core/config/plugin/observers"
import { Document, Event, Info } from "@zonecode/schema/config"
import { Global } from "@zonecode/util/global"
import { Effect } from "effect"
import { withTempDir } from "../fixture/tmpdir"
import { it } from "../lib/effect"
import { PluginTestLayer } from "../plugin/fixture"
import { localWorkspaceConnector } from "../fixture/location"

describe("ConfigObservers.snapshot", () => {
  it.live("applies availability and reloads changed config", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        const project = path.join(tmp.path, "project")
        yield* Effect.promise(async () => {
          await fs.mkdir(project)
          await fs.writeFile(path.join(project, "tracked.txt"), "one\n")
          await $`git init`.cwd(project).quiet()
          await $`git -c core.fsmonitor=false add .`.cwd(project).quiet()
        })

        yield* Effect.gen(function* () {
          const snapshot = yield* Snapshot.Service
          const bus = yield* Bus.Service
          const config = yield* Config.Test
          const plugins = yield* Plugin.Service
          yield* config.setEntries([new Document({ type: "document", info: new Info({ snapshots: false }) })])
          yield* ConfigObservers.snapshot.effect(yield* PluginHost.make(plugins, "test"))

          expect(yield* snapshot.capture()).toBeUndefined()

          yield* config.setEntries([new Document({ type: "document", info: new Info({ snapshots: true }) })])
          yield* bus.publish(Event.Updated, {})
          for (let attempt = 0; attempt < 200; attempt++) {
            if ((yield* snapshot.capture()) !== undefined) return
            yield* Effect.sleep("10 millis")
          }
          yield* Effect.die(new Error("Timed out waiting for snapshot config reload"))
        }).pipe(
          Effect.provide(
            AppNodeBuilder.build(Snapshot.node, [
              Location.node.replace(Location.boundNode(Location.Ref.make({ zone: "test", directory: AbsolutePath.make(project) }))),
              Global.node.replace(Global.layerWith({ data: tmp.path, config: path.join(tmp.path, "config") })), localWorkspaceConnector ]),
          ),
        )
      }),
    ).pipe(Effect.provide(PluginTestLayer)),
  )
})
