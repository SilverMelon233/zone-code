import { Config } from "@zonecode/core/config"
import { Location } from "@zonecode/core/location"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { AbsolutePath } from "@zonecode/core/schema"
import { ShellSelect } from "@zonecode/core/shell/select"
import { Global } from "@zonecode/util/global"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

export const ConfigHandler = HttpApiBuilder.group(Api, "server.config", (handlers) =>
  Effect.gen(function* () {
    const global = yield* Global.Service
    const locations = yield* LocationServiceMap.Service
    const services = locations.get(Location.Ref.make({ zone: "config", directory: AbsolutePath.make(global.config) }))
    return handlers
      .handle(
        "config.get",
        Effect.fnUntraced(function* () {
          return yield* Config.Service.use((config) => config.entries()).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
      .handle(
        "config.update",
        Effect.fnUntraced(function* (ctx) {
          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            if (!config.update) return yield* Effect.die(new Error("Config updates are unavailable"))
            return yield* config.update(ctx.payload).pipe(Effect.orDie)
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
      .handle(
        "config.shells",
        Effect.fnUntraced(function* () {
          return yield* Effect.gen(function* () {
            const shell = yield* ShellSelect.Service
            if (!shell.list) return yield* Effect.die(new Error("Shell discovery is unavailable"))
            return yield* shell.list()
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
  }),
)
