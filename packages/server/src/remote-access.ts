export * as RemoteAccess from "./remote-access"

import { Config } from "@zonecode/core/config"
import { Location } from "@zonecode/core/location"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { ManagedPolicy } from "@zonecode/core/managed-policy"
import { AbsolutePath } from "@zonecode/core/schema"
import { Global } from "@zonecode/util/global"
import { Effect, Option } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"

/**
 * Reads the `experimental.server.remote` statement denying remote access, if any. Managed policy is server-wide, so it is
 * read from the server's base config Location as loaded now: a Console workspace's policy counts once its plugin has
 * loaded it.
 */
export const make = Effect.gen(function* () {
  const global = yield* Global.Service
  const locations = yield* LocationServiceMap.Service
  return Config.Service.use((config) => config.entries()).pipe(
    Effect.map((entries) => ManagedPolicy.match(ManagedPolicy.statements(entries), "experimental.server.remote", "*")),
    Effect.provide(locations.get(Location.Ref.make({ zone: "config", directory: AbsolutePath.make(global.config) }))),
    Effect.orDie,
    Effect.map((policy) => (policy?.effect === "deny" ? `${policy.message}: remote access is turned off` : undefined)),
  )
})

// Requests from other machines are refused while the policy denies remote access. Tunnel traffic arrives over
// loopback, so the tunnel itself does not start when the policy denies access.
export const layer = HttpRouter.middleware(
  Effect.gen(function* () {
    const denied = yield* make
    return (effect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        if (!remotePeer(request)) return yield* effect
        const message = yield* denied
        if (message === undefined) return yield* effect
        return HttpServerResponse.jsonUnsafe({ _tag: "ForbiddenError", message }, { status: 403 })
      })
  }),
  { global: true },
)

// Requests without a socket (embedded routes, workerd) and Unix socket requests have no peer address.
function remotePeer(request: HttpServerRequest.HttpServerRequest) {
  const address = Option.getOrUndefined(request.remoteAddress)
  return address !== undefined && !/^(127\.|::1$|::ffff:127\.)/.test(address)
}
