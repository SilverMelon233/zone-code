import { Integration } from "@zonecode/core/integration"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiSchema } from "effect/http-api"
import { Api } from "../api"
import {
  IntegrationAttemptNotFoundError,
  IntegrationMethodNotFoundError,
  IntegrationNotFoundError,
  InvalidRequestError,
} from "@zonecode/protocol/errors"
import { Location } from "@zonecode/core/location"
import { LocationServiceMap } from "@zonecode/core/location-service-map"
import { AbsolutePath } from "@zonecode/core/schema"
import { Global } from "@zonecode/util/global"
import { WellKnown } from "@zonecode/core/wellknown"
import { Config } from "@zonecode/core/config"
import { ManagedPolicy } from "@zonecode/core/managed-policy"

const statements = Effect.fnUntraced(function* () {
  const config = yield* Config.Service
  return ManagedPolicy.statements(yield* config.entries())
})

// `integration.connect` decides which integrations are listed and can be connected. Credential creation shares it.
export const requireConnectable = Effect.fnUntraced(function* (integrationID: Integration.ID) {
  const denied = ManagedPolicy.match(yield* statements(), "integration.connect", integrationID)
  if (denied?.effect !== "deny") return
  return yield* new InvalidRequestError({
    message: `${denied.message}: connecting ${integrationID} is not allowed`,
    kind: "integration_policy",
  })
})

const authorize = <A, R>(effect: Effect.Effect<A, Integration.AuthorizationError, R>) =>
  effect.pipe(
    Effect.mapError(
      (error) =>
        new InvalidRequestError({
          message:
            error.cause instanceof Error && error.cause.message.trim() ? error.cause.message : "Authentication failed",
          kind: "integration_authorization",
        }),
    ),
  )

export const IntegrationHandler = HttpApiBuilder.group(Api, "server.integration", (handlers) =>
  Effect.gen(function* () {
    const global = yield* Global.Service
    const locations = yield* LocationServiceMap.Service
    const services = locations.get(Location.Ref.make({ zone: "config", directory: AbsolutePath.make(global.config) }))
    return handlers
      .handle(
        "integration.list",
        Effect.fnUntraced(function* () {
          return yield* Effect.gen(function* () {
            const service = yield* Integration.Service
            const current = yield* statements()
            const integrations = yield* service.list()
            return integrations.filter(
              (integration) => ManagedPolicy.decision(current, "integration.connect", integration.id) !== "deny",
            )
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
      .handle(
        "integration.get",
        Effect.fnUntraced(function* (ctx) {
          return yield* Effect.gen(function* () {
            const service = yield* Integration.Service
            const integration = yield* service.get(ctx.params.integrationID)
            if (!integration)
              return yield* new IntegrationNotFoundError({
                integrationID: ctx.params.integrationID,
                message: `Integration not found: ${ctx.params.integrationID}`,
              })
            return integration
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
      .handle(
        "integration.wellknown.add",
        Effect.fnUntraced(function* (ctx) {
          yield* Effect.gen(function* () {
            const wellknown = yield* WellKnown.Service
            const integration = yield* Integration.Service
            // Well-known sources are integrations keyed by their origin as entered.
            yield* requireConnectable(Integration.ID.make(ctx.payload.url.replace(/\/+$/, "")))
            yield* wellknown
              .add(ctx.payload.url)
              .pipe(
                Effect.mapError(
                  (error) => new InvalidRequestError({ message: error.message, kind: "well_known_discovery" }),
                ),
              )
            yield* integration.reload()
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "integration.connect.key",
        Effect.fnUntraced(function* (ctx) {
          yield* Effect.gen(function* () {
            yield* requireConnectable(ctx.params.integrationID)
            const service = yield* Integration.Service
            if (!(yield* service.get(ctx.params.integrationID)))
              return yield* new IntegrationNotFoundError({
                integrationID: ctx.params.integrationID,
                message: `Integration not found: ${ctx.params.integrationID}`,
              })
            yield* authorize(
              service.connection.key({
                integrationID: ctx.params.integrationID,
                key: ctx.payload.key,
                answer: ctx.payload.answer,
                label: ctx.payload.label,
              }),
            )
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "integration.connect.external",
        Effect.fnUntraced(function* (ctx) {
          yield* Effect.gen(function* () {
            yield* requireConnectable(ctx.params.integrationID)
            const service = yield* Integration.Service
            if (!(yield* service.get(ctx.params.integrationID)))
              return yield* new IntegrationNotFoundError({
                integrationID: ctx.params.integrationID,
                message: `Integration not found: ${ctx.params.integrationID}`,
              })
            yield* authorize(
              service.connection.external({
                integrationID: ctx.params.integrationID,
                methodID: ctx.payload.methodID,
                answer: ctx.payload.answer,
                label: ctx.payload.label,
              }),
            )
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "integration.oauth.connect",
        Effect.fnUntraced(function* (ctx) {
          return yield* Effect.gen(function* () {
            yield* requireConnectable(ctx.params.integrationID)
            const service = yield* Integration.Service
            return yield* authorize(
              service.oauth.connect({
                integrationID: ctx.params.integrationID,
                methodID: ctx.payload.methodID,
                answer: ctx.payload.answer,
                label: ctx.payload.label,
              }),
            )
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
      .handle(
        "integration.oauth.status",
        Effect.fnUntraced(function* (ctx) {
          return yield* Effect.gen(function* () {
            const service = yield* Integration.Service
            return yield* service.oauth
              .status({
                integrationID: ctx.params.integrationID,
                attemptID: ctx.params.attemptID,
              })
              .pipe(
                Effect.mapError(
                  (error) =>
                    new IntegrationAttemptNotFoundError({
                      integrationID: error.integrationID,
                      attemptID: error.attemptID,
                      message: `OAuth attempt not found: ${error.attemptID}`,
                    }),
                ),
              )
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
      .handle(
        "integration.oauth.complete",
        Effect.fnUntraced(function* (ctx) {
          yield* Effect.gen(function* () {
            const service = yield* Integration.Service
            yield* service.oauth
              .complete({
                integrationID: ctx.params.integrationID,
                attemptID: ctx.params.attemptID,
                code: ctx.payload.code,
              })
              .pipe(
                Effect.mapError((error) => {
                  if (error._tag === "Integration.AttemptNotFound")
                    return new IntegrationAttemptNotFoundError({
                      integrationID: error.integrationID,
                      attemptID: error.attemptID,
                      message: `OAuth attempt not found: ${error.attemptID}`,
                    })
                  if (error._tag === "Integration.CodeRequired")
                    return new InvalidRequestError({
                      message: "Authorization code is required",
                      kind: "integration_code_required",
                    })
                  return new InvalidRequestError({
                    message:
                      error.cause instanceof Error && error.cause.message.trim()
                        ? error.cause.message
                        : "Authentication failed",
                    kind: "integration_authorization",
                  })
                }),
              )
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "integration.oauth.cancel",
        Effect.fnUntraced(function* (ctx) {
          yield* Effect.gen(function* () {
            const service = yield* Integration.Service
            yield* service.oauth.cancel({
              integrationID: ctx.params.integrationID,
              attemptID: ctx.params.attemptID,
            })
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "integration.command.connect",
        Effect.fnUntraced(function* (ctx) {
          return yield* Effect.gen(function* () {
            yield* requireConnectable(ctx.params.integrationID)
            const service = yield* Integration.Service
            const integration = yield* service.get(ctx.params.integrationID)
            if (!integration)
              return yield* new IntegrationNotFoundError({
                integrationID: ctx.params.integrationID,
                message: `Integration not found: ${ctx.params.integrationID}`,
              })
            if (!integration.methods.some((method) => method.type === "command" && method.id === ctx.payload.methodID))
              return yield* new IntegrationMethodNotFoundError({
                integrationID: ctx.params.integrationID,
                methodID: ctx.payload.methodID,
                message: `Integration method not found: ${ctx.payload.methodID}`,
              })
            return yield* authorize(
              service.command.connect({
                integrationID: ctx.params.integrationID,
                methodID: ctx.payload.methodID,
                label: ctx.payload.label,
              }),
            )
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
      .handle(
        "integration.command.status",
        Effect.fnUntraced(function* (ctx) {
          return yield* Effect.gen(function* () {
            const service = yield* Integration.Service
            return yield* service.command
              .status({
                integrationID: ctx.params.integrationID,
                attemptID: ctx.params.attemptID,
              })
              .pipe(
                Effect.mapError(
                  (error) =>
                    new IntegrationAttemptNotFoundError({
                      integrationID: error.integrationID,
                      attemptID: error.attemptID,
                      message: `Command attempt not found: ${error.attemptID}`,
                    }),
                ),
              )
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
        }),
      )
      .handle(
        "integration.command.cancel",
        Effect.fnUntraced(function* (ctx) {
          yield* Effect.gen(function* () {
            const service = yield* Integration.Service
            yield* service.command.cancel({
              integrationID: ctx.params.integrationID,
              attemptID: ctx.params.attemptID,
            })
          }).pipe(Effect.provide(services), Effect.catchTag("FileSystem.DirectoryNotFoundError", Effect.die))
          return HttpApiSchema.NoContent.make()
        }),
      )
  }),
)
