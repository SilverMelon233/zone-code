import { describe, expect } from "bun:test"
import { Bus } from "@zonecode/core/bus"
import { Config } from "@zonecode/core/config"
import { ConfigSessionSearchPlugin } from "@zonecode/core/config/plugin/session-search"
import { Plugin } from "@zonecode/core/plugin"
import { PluginHost } from "@zonecode/core/plugin/host"
import { SessionSearchBuild } from "@zonecode/core/session/search-build"
import { Document, Event, Info } from "@zonecode/schema/config"
import { ConfigExperimental } from "@zonecode/schema/config/experimental"
import { Effect, Layer } from "effect"
import { it } from "../lib/effect"
import { drain } from "../lib/clock"
import { PluginTestLayer } from "../plugin/fixture"

const documents = (on: boolean) => [
  new Document({ type: "document", info: new Info({ experimental: new ConfigExperimental.Info({ sqlite_fts: on }) }) }),
]

describe("ConfigSessionSearchPlugin.Plugin", () => {
  it.effect("starts the build once the location's config turns sqlite_fts on", () => {
    const starts = { count: 0 }
    const build = Layer.succeed(
      SessionSearchBuild.Service,
      SessionSearchBuild.Service.of({
        start: Effect.sync(() => starts.count++),
        run: Effect.void,
      }),
    )
    return Effect.gen(function* () {
      const bus = yield* Bus.Service
      const config = yield* Config.Test
      const plugins = yield* Plugin.Service
      yield* config.setEntries(documents(false))
      yield* ConfigSessionSearchPlugin.Plugin.effect(yield* PluginHost.make(plugins, "test"))
      expect(starts.count).toBe(0)

      yield* config.setEntries(documents(true))
      yield* bus.publish(Event.Updated, {})
      yield* drain
      expect(starts.count).toBe(1)
      yield* bus.publish(Event.Updated, {})
      yield* drain
      expect(starts.count).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(build), Effect.provide(PluginTestLayer))
  })

  it.effect("starts the build immediately when sqlite_fts is already on at load", () => {
    const starts = { count: 0 }
    const build = Layer.succeed(
      SessionSearchBuild.Service,
      SessionSearchBuild.Service.of({
        start: Effect.sync(() => starts.count++),
        run: Effect.void,
      }),
    )
    return Effect.gen(function* () {
      const config = yield* Config.Test
      const plugins = yield* Plugin.Service
      yield* config.setEntries(documents(true))
      yield* ConfigSessionSearchPlugin.Plugin.effect(yield* PluginHost.make(plugins, "test"))
      expect(starts.count).toBe(1)
    }).pipe(Effect.scoped, Effect.provide(build), Effect.provide(PluginTestLayer))
  })
})
