import { Instance } from "@zonecode/core/instance/service"
import { Session } from "@zonecode/core/session"
import { LocationNotFoundError, InvalidRequestError, SessionNotFoundError } from "@zonecode/protocol/errors"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { HttpApiMiddleware } from "effect/http-api"
import { locationErrors, sessionInfo, type LocationServices } from "../location"

export class FormLocationMiddleware extends HttpApiMiddleware.Service<
  FormLocationMiddleware,
  { provides: LocationServices }
>()("@zonecode/HttpApiFormLocation", {
  error: [InvalidRequestError, SessionNotFoundError, LocationNotFoundError],
}) {}

export const formLocationLayer = Layer.effect(
  FormLocationMiddleware,
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const instances = yield* Instance.Service

    return FormLocationMiddleware.of((effect, options) =>
      Effect.gen(function* () {
        const route = yield* HttpRouter.RouteContext
        const session = yield* sessionInfo(sessions, route.params.sessionID)
        // Forms live in memory, so a Session without live capabilities has none pending. Listing must
        // not boot its Location: clients poll whole subagent trees, including deleted worktrees.
        if (options.endpoint.identifier === "session.form.list" && instances.live && !(yield* instances.live(session)))
          return HttpServerResponse.jsonUnsafe({ data: [] })
        return yield* effect.pipe(instances.provide(session), locationErrors)
      }),
    )
  }),
)
