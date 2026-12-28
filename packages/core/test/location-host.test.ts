import { describe, expect } from "bun:test"
import { Cause, Context, Deferred, Effect, Exit, Layer, Scope } from "effect"
import { makeGlobalNode, Node } from "@zonecode/util/effect/app-node"
import { LayerNode } from "@zonecode/util/effect/layer-node"
import { Global } from "@zonecode/util/global"
import { Bus } from "@zonecode/core/bus"
import { Database } from "@zonecode/core/database/database"
import { AppNodeBuilder } from "@zonecode/core/effect/app-node-builder"
import { ThinkingSignature } from "@zonecode/core/session/thinking-signature"
import { Watcher } from "@zonecode/core/filesystem/watcher"
import { Instance } from "@zonecode/core/instance"
import { Location } from "@zonecode/core/location"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { AbsolutePath } from "@zonecode/core/schema"
import { tempGlobalLayer } from "./fixture/global"
import { offlineModels } from "./fixture/models"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const it = testEffect(Layer.empty)

// ThinkingSignature is a global every Location reaches but no host root below does: only Stage 1 builds it.
function thinkingSignatureGlobal(build: (locations: LocationServiceMap.Interface) => Effect.Effect<void>) {
  const state = { acquired: 0, locations: undefined as LocationServiceMap.Interface | undefined }
  const stub = Layer.succeed(ThinkingSignature.Service, ThinkingSignature.Service.of({} as never))
  const replacement = ThinkingSignature.node.replace(
    makeGlobalNode({
      service: ThinkingSignature.Service,
      layer: Layer.unwrap(
        Effect.gen(function* () {
          state.acquired++
          state.locations = yield* LocationServiceMap.Service
          yield* build(state.locations)
          return stub
        }),
      ),
      deps: [LocationServiceMap.node],
    }),
  )
  return {
    state,
    replacements: [
      Global.node.replace(tempGlobalLayer),
      Watcher.node.replace(Watcher.configured({ enabled: false })),
      offlineModels,
      replacement,
    ],
  }
}

const locationAt = Effect.fn(function* () {
  const dir = yield* tmpdirScoped()
  return Location.Ref.make({ zone: "test", directory: AbsolutePath.make(dir.path) })
})

describe("location host", () => {
  it.live("does not build Location globals until a Location actually boots", () =>
    Effect.gen(function* () {
      const api = thinkingSignatureGlobal(() => Effect.void)
      yield* Layer.build(AppNodeBuilder.build(LayerNode.group([Database.node, Bus.node]), api.replacements))
      expect(api.state.acquired).toBe(0)
      yield* Layer.build(AppNodeBuilder.build(LocationServiceMap.node, api.replacements))
      expect(api.state.acquired).toBe(0)
    }),
  )

  it.live("builds Location globals once on first Location boot, and every Location reads them across reloads", () =>
    Effect.gen(function* () {
      // Create temp directories before building the host so their cleanup runs after Locations close.
      const [first, second] = [yield* locationAt(), yield* locationAt()]
      const api = thinkingSignatureGlobal(() => Effect.void)
      const context = yield* Layer.build(AppNodeBuilder.build(LocationServiceMap.node, api.replacements))
      expect(api.state.acquired).toBe(0)
      const locations = Context.get(context, LocationServiceMap.Service)
      const directory = (ref: Location.Ref) =>
        Location.Service.pipe(
          Effect.provide(locations.get(ref)),
          Effect.scoped,
          Effect.map((info) => info.directory),
        )

      expect(yield* Effect.all([directory(first), directory(second)], { concurrency: "unbounded" })).toEqual([
        first.directory,
        second.directory,
      ])
      expect(api.state.acquired).toBe(1)
      yield* locations.invalidate(first)
      expect(yield* directory(first)).toBe(first.directory)
      expect(api.state.acquired).toBe(1)
    }),
  )

  it.live("rejects global replacements passed to Instance.layer alongside a host", () =>
    Effect.gen(function* () {
      const ref = yield* locationAt()
      expect(() =>
        Instance.layer(ref, {
          host: { tag: Node.tags.values.global, context: Context.empty() },
          replacements: [ThinkingSignature.node.replace(Layer.succeed(ThinkingSignature.Service, ThinkingSignature.Service.of({} as never)))],
        }),
      ).toThrow("Cannot replace @zonecode/ThinkingSignature in a child graph")
    }),
  )

  it.live("fails a synchronous Location boot from inside Stage 1 instead of deadlocking", () =>
    Effect.gen(function* () {
      const ref = yield* locationAt()
      const api = thinkingSignatureGlobal((locations) =>
        Effect.scoped(locations.contextEffect(ref)).pipe(Effect.orDie, Effect.asVoid),
      )
      const context = yield* Layer.build(AppNodeBuilder.build(LocationServiceMap.node, api.replacements))
      const locations = Context.get(context, LocationServiceMap.Service)
      const exit = yield* Effect.scoped(locations.contextEffect(ref)).pipe(Effect.exit)
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("still building globals")
    }),
  )

  it.live("lets a forked background fiber during Stage 1 await hostContext instead of failing", () =>
    Effect.gen(function* () {
      const ref = yield* locationAt()
      const result = yield* Deferred.make<AbsolutePath>()
      const api = thinkingSignatureGlobal((locations) =>
        Effect.gen(function* () {
          yield* Effect.scoped(
            locations.contextEffect(ref).pipe(Effect.map((ctx) => Context.get(ctx, Location.Service).directory)),
          ).pipe(
            Effect.flatMap((dir) => Deferred.succeed(result, dir)),
            Effect.forkDetach,
          )
          // Give the forked fiber a turn to reach the host before Stage 1 finishes.
          yield* Effect.yieldNow
        }),
      )
      const context = yield* Layer.build(AppNodeBuilder.build(LocationServiceMap.node, api.replacements))
      const locations = Context.get(context, LocationServiceMap.Service)
      expect(
        yield* Effect.scoped(
          locations.contextEffect(ref).pipe(Effect.map((ctx) => Context.get(ctx, Location.Service).directory)),
        ),
      ).toBe(ref.directory)
      expect(yield* Deferred.await(result)).toBe(ref.directory)
      expect(api.state.acquired).toBe(1)
    }),
  )

  it.live("fails the host context when Stage 1 fails", () =>
    Effect.gen(function* () {
      const ref = yield* locationAt()
      const api = thinkingSignatureGlobal(() => Effect.die(new Error("stage 1 broke")))
      const context = yield* Layer.build(AppNodeBuilder.build(LocationServiceMap.node, api.replacements))
      const locations = Context.get(context, LocationServiceMap.Service)
      const exit = yield* Effect.scoped(locations.contextEffect(ref)).pipe(Effect.exit)
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("stage 1 broke")
      // The failed host is shared: a retry fails the same way without building Stage 1 again.
      const retry = yield* Effect.scoped(locations.contextEffect(ref)).pipe(Effect.exit)
      expect(Exit.isFailure(retry) && Cause.pretty(retry.cause)).toContain("stage 1 broke")
      expect(api.state.acquired).toBe(1)
    }),
  )

  it.live("interrupts Location lookups cleanly after the host scope closes", () =>
    Effect.gen(function* () {
      const ref = yield* locationAt()
      const api = thinkingSignatureGlobal(() => Effect.void)
      const scope = yield* Scope.make()
      const context = yield* Layer.buildWithScope(
        AppNodeBuilder.build(LocationServiceMap.node, api.replacements),
        scope,
      )
      const locations = Context.get(context, LocationServiceMap.Service)
      yield* Scope.close(scope, Exit.void)
      const exit = yield* Effect.scoped(locations.contextEffect(ref)).pipe(Effect.exit)
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
    }),
  )
})
