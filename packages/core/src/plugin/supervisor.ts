export * as PluginSupervisor from "./supervisor.js"

import { Event } from "@zonecode/schema/config"
import { Effect, Layer, Stream } from "effect"
import { makeLocationNode } from "@zonecode/util/effect/app-node"
import { Bus } from "../bus.js"
import { Plugin } from "../plugin.js"
import { InstancePlugins } from "./instance.js"
import { PluginInternal } from "./internal.js"
import { SdkPlugins } from "./sdk.js"

// Only built-in plugins ship with ZoneCode. Extensions are added by changing the repository itself,
// so there is no configured package, directory, update, or GUI plugin source to load here.
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* Plugin.Service
    const sdk = yield* SdkPlugins.Service
    const instance = yield* InstancePlugins.Service
    const bus = yield* Bus.Service
    const internal = yield* PluginInternal.list()
    let release: Effect.Effect<void> | undefined = yield* registry.hold()
    yield* Effect.addFinalizer(() => release ?? Effect.void)
    // Built-ins capture services from this layer; unload them before those services close.
    yield* Effect.addFinalizer(registry.close)

    const activate = Effect.fn("PluginSupervisor.activate")(function* () {
      const pre = [...internal.pre, ...sdk.all(), ...instance.all()]
      const post = internal.post
      yield* registry.activate([...pre, ...post])
      const settled = release
      release = undefined
      if (settled) yield* settled
    })

    // Activation runs in the background so Location boot and early catalog reads never wait on a slow plugin.
    yield* activate().pipe(
      Effect.catchCause((cause) => Effect.logError("failed to load plugins", { cause })),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* bus.subscribe([Event.Updated, SdkPlugins.Updated]).pipe(
      Stream.debounce("100 millis"),
      Stream.runForEach(() =>
        Effect.gen(function* () {
          if (!release) release = yield* registry.hold()
          yield* activate().pipe(Effect.catchCause((cause) => Effect.logError("failed to reload plugins", { cause })))
        }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )
  }),
)

const nodeDeps = [
  Plugin.node,
  SdkPlugins.node,
  InstancePlugins.node,
  Bus.node,
  PluginInternal.requirements,
] as const

export const node = makeLocationNode({ name: "plugin-supervisor", layer, deps: nodeDeps })
