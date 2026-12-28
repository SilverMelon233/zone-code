import { Model } from "@zonecode/core/model"
import { Location } from "@zonecode/core/location"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { AbsolutePath } from "@zonecode/core/schema"
import { Global } from "@zonecode/util/global"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

export const ModelHandler = HttpApiBuilder.group(Api, "server.model", (handlers) =>
  Effect.gen(function* () {
    const global = yield* Global.Service
    const locations = yield* LocationServiceMap.Service
    const services = locations.get(Location.Ref.make({ zone: "config", directory: AbsolutePath.make(global.config) }))
    return handlers
      .handle(
        "model.list",
        Effect.fnUntraced(function* (ctx) {
          return yield* Effect.gen(function* () {
            const models = yield* Model.Service
            return yield* models.available(ctx.query.types)
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
      .handle(
        "model.default",
        Effect.fnUntraced(function* () {
          return yield* Effect.gen(function* () {
            const models = yield* Model.Service
            return yield* models.default()
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
  }),
)
