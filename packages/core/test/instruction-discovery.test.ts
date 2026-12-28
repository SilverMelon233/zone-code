import { describe, expect } from "bun:test"
import { Deferred, Effect, Fiber, Layer, Stream } from "effect"
import fs from "fs/promises"
import path from "path"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { Bus } from "@zonecode/core/bus"
import { Config } from "@zonecode/core/config"
import { ConfigInstructionPlugin } from "@zonecode/core/config/plugin/instruction"
import { Environment } from "@zonecode/core/environment/index"
import { Watcher } from "@zonecode/core/filesystem/watcher"
import { InstructionDiscovery } from "@zonecode/core/instruction-discovery"
import { Location } from "@zonecode/core/location"
import { AbsolutePath } from "@zonecode/core/schema"
import { Document, Info } from "@zonecode/schema/config"
import { FSUtil } from "@zonecode/util/fs-util"
import { Global } from "@zonecode/util/global"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { tempGlobalLayer } from "./fixture/global"
import { hostEnvironmentLayer } from "./fixture/environment"
import { location } from "./fixture/location"
import { tmpdirScoped } from "./fixture/tmpdir"
import { readInitial, readUpdate, state } from "./lib/instructions"
import { testEffect } from "./lib/effect"
import { host } from "./plugin/host"

const it = testEffect(Layer.empty)

const instructionLayer = (input: {
  config?: string
  home?: string
  locationServiceLayer: Layer.Layer<Location.Service>
  environmentLayer?: Layer.Layer<Environment.Service>
  instructions?: string[]
  project?: boolean
}) => {
  const watcher = Watcher.testLayer
  const config = Config.testLayer(input.instructions ? [configured(input.instructions)] : [])
  return Layer.mergeAll(
    AppNodeBuilder.build(
      LayerNode.group([
        InstructionDiscovery.node,
        Bus.node,
        Config.node,
        Environment.node,
        FSUtil.node,
        Global.node,
        Location.node,
        Watcher.node,
      ]),
      [
        Config.node.replace(config),
        InstructionDiscovery.node.replace(
          InstructionDiscovery.configured({ location: input.project, global: true, claude: true }),
        ),
        Global.node.replace(
          input.config || input.home
            ? Global.layerWith({
                ...(input.config ? { config: input.config } : {}),
                ...(input.home ? { home: input.home } : {}),
              })
            : tempGlobalLayer,
        ),
        Location.node.replace(input.locationServiceLayer),
        Watcher.node.replace(watcher),
        ...(input.environmentLayer ? [Environment.node.replace(input.environmentLayer)] : [Environment.node.replace(hostEnvironmentLayer)]), ]),
    watcher,
    config,
  )
}

const start = Effect.fnUntraced(function* (ctx = host()) {
  yield* ConfigInstructionPlugin.Plugin.effect(ctx)
  return yield* InstructionDiscovery.Service
})

const configured = (instructions: string[]) => new Document({ type: "document", info: new Info({ instructions }) })

const memoryLocalEnvironment = (readOverride?: Environment.Files["read"]) => {
  const memory = Environment.make(Environment.localID, Environment.makeMemoryDriver(), { local: true, path })
  return Layer.succeed(
    Environment.Service,
    Environment.Service.of(readOverride ? { ...memory, files: { ...memory.files, read: readOverride } } : memory),
  )
}

function emitAndWait(update: Watcher.Update) {
  return Effect.gen(function* () {
    const watcher = yield* Watcher.Test
    yield* triggerAndWait(watcher.emit(update))
  })
}

function triggerAndWait<E, R>(trigger: Effect.Effect<void, E, R>) {
  return Effect.gen(function* () {
    const bus = yield* Bus.Service
    const updated = yield* Deferred.make<void>()
    const fiber = yield* bus.subscribe(InstructionDiscovery.Event.Updated).pipe(
      Stream.runForEach(() => Deferred.succeed(updated, undefined).pipe(Effect.asVoid)),
      Effect.forkScoped,
    )
    yield* Effect.yieldNow
    yield* trigger
    yield* Deferred.await(updated).pipe(Effect.timeout("2 seconds"))
    yield* Fiber.interrupt(fiber)
  })
}

describe("ConfigInstructionPlugin.Plugin", () => {
  it.live("loads only zone-root ZONEINFO.md, README.md and DEVELOP.md, never global or ancestor AGENTS/CLAUDE", () =>
    tmpdirScoped().pipe(
      Effect.flatMap((tmp) => {
        const directory = path.join(tmp.path, "zone")
        const global = path.join(tmp.path, "global")
        const home = path.join(tmp.path, "home")
        return Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await fs.mkdir(directory, { recursive: true })
            await fs.mkdir(global, { recursive: true })
            await fs.mkdir(path.join(home, ".claude"), { recursive: true })
            await fs.writeFile(path.join(global, "AGENTS.md"), "global-agents")
            await fs.writeFile(path.join(home, ".claude", "CLAUDE.md"), "global-claude")
            await fs.writeFile(path.join(tmp.path, "AGENTS.md"), "ancestor-agents")
            await fs.writeFile(path.join(directory, "AGENTS.md"), "ignored-agents")
            await fs.writeFile(path.join(directory, "CLAUDE.md"), "ignored-claude")
            await fs.writeFile(path.join(directory, "ZONEINFO.md"), "zone info")
            await fs.writeFile(path.join(directory, "README.md"), "zone readme")
            await fs.writeFile(path.join(directory, "DEVELOP.md"), "zone develop")
          })
          const discovery = yield* start()
          const watcher = yield* Watcher.Test
          expect(yield* watcher.subscriptions()).toEqual([
            { path: path.join(directory, "ZONEINFO.md"), type: "file" },
            { path: path.join(directory, "README.md"), type: "file" },
            { path: path.join(directory, "DEVELOP.md"), type: "file" },
          ])
          const initialized = yield* readInitial(yield* discovery.load())
          expect(initialized.text).toBe(
            [
              `Instructions from: ${path.join(directory, "ZONEINFO.md")}\nzone info`,
              `Instructions from: ${path.join(directory, "README.md")}\nzone readme`,
              `Instructions from: ${path.join(directory, "DEVELOP.md")}\nzone develop`,
            ].join("\n\n"),
          )
          expect(initialized.text).not.toContain("global-agents")
          expect(initialized.text).not.toContain("global-claude")
          expect(initialized.text).not.toContain("ignored")
          expect(initialized.text).not.toContain("ancestor-agents")

          yield* Effect.promise(() => fs.writeFile(path.join(directory, "DEVELOP.md"), "changed"))
          yield* emitAndWait({ type: "update", path: path.join(directory, "DEVELOP.md") })
          const changed = (yield* readUpdate(yield* discovery.load(), initialized)).text
          expect(changed).toContain(`The instructions changed:\nInstructions from: ${path.join(directory, "DEVELOP.md")}\nchanged`)
          expect(changed).not.toContain("zone readme")
        }).pipe(
          Effect.provide(
            instructionLayer({
              config: global,
              home,
              locationServiceLayer: Layer.succeed(
                Location.Service,
                Location.Service.of(location({ zone: "test", directory: AbsolutePath.make(directory) })),
              ),
            }),
          ),
        )
      }),
    ),
  )

  it.live("keeps configured instruction files alongside zone ZONEINFO/README/DEVELOP", () =>
    tmpdirScoped().pipe(
      Effect.flatMap((tmp) => {
        const directory = path.join(tmp.path, "zone")
        const rules = path.join(directory, "rules", "a.md")
        return Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await fs.mkdir(path.dirname(rules), { recursive: true })
            await fs.writeFile(path.join(directory, "ZONEINFO.md"), "zone info")
            await fs.writeFile(path.join(directory, "README.md"), "zone readme")
            await fs.writeFile(path.join(directory, "DEVELOP.md"), "zone develop")
            await fs.writeFile(rules, "rule a")
          })
          const discovery = yield* start()
          const initialized = yield* readInitial(yield* discovery.load())
          expect(initialized.text).toBe(
            [
              `Instructions from: ${path.join(directory, "ZONEINFO.md")}\nzone info`,
              `Instructions from: ${path.join(directory, "README.md")}\nzone readme`,
              `Instructions from: ${path.join(directory, "DEVELOP.md")}\nzone develop`,
              `Instructions from: ${rules}\nrule a`,
            ].join("\n\n"),
          )
        }).pipe(
          Effect.provide(
            instructionLayer({
              config: path.join(tmp.path, "global"),
              instructions: ["rules/*.md"],
              locationServiceLayer: Layer.succeed(
                Location.Service,
                Location.Service.of(location({ zone: "test", directory: AbsolutePath.make(directory) })),
              ),
            }),
          ),
        )
      }),
    ),
  )

  it.effect("isolates transient environment failure without failing activation", () =>
    Effect.gen(function* () {
      const discovery = yield* start()
      expect(
        (yield* readUpdate(
          yield* discovery.load(),
          state({ "core/instructions": [{ path: "/zone/README.md", content: "old" }] }),
        )).changed,
      ).toBe(false)
    }).pipe(
      Effect.provide(
        instructionLayer({
          environmentLayer: memoryLocalEnvironment((filepath) =>
            Effect.fail(new Environment.Failed({ path: filepath, cause: new Error("EIO") })),
          ),
          locationServiceLayer: Layer.succeed(
            Location.Service,
            Location.Service.of(location({ zone: "test", directory: AbsolutePath.make("/zone") })),
          ),
        }),
      ),
    ),
  )
})
