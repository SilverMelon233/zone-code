import { Provider } from "@zonecode/core/provider"
import { Location } from "@zonecode/core/location"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { AbsolutePath } from "@zonecode/core/schema"
import { ProviderNotFoundError } from "@zonecode/protocol/errors"
import { Global } from "@zonecode/util/global"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

export const ProviderHandler = HttpApiBuilder.group(Api, "server.provider", (handlers) =>
  Effect.gen(function* () {
    const global = yield* Global.Service
    const locations = yield* LocationServiceMap.Service
    const services = locations.get(Location.Ref.make({ zone: "config", directory: AbsolutePath.make(global.config) }))
    return handlers
      .handle(
        "provider.list",
        Effect.fnUntraced(function* () {
          return yield* Effect.gen(function* () {
            const providers = yield* Provider.Service
            return yield* providers.available()
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
      .handle(
        "provider.get",
        Effect.fnUntraced(function* (ctx) {
          return yield* Effect.gen(function* () {
            const providers = yield* Provider.Service
            const provider = yield* providers.get(ctx.params.providerID)
            if (!provider)
              return yield* new ProviderNotFoundError({
                providerID: ctx.params.providerID,
                message: `Provider not found: ${ctx.params.providerID}`,
              })
            return provider
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
  }),
)
