import { ZoneDaemon } from "@zonecode/core/zone/client"
import { ConflictError, InvalidRequestError } from "@zonecode/protocol/errors"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

const zoneName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export const ZoneHandler = HttpApiBuilder.group(Api, "server.zone", (handlers) =>
  handlers
    .handle(
      "zone.list",
      Effect.fnUntraced(function* () {
        const list = yield* ZoneDaemon.zones().pipe(Effect.orElseSucceed(() => []))
        return { data: list.map((zone) => ({ name: zone.name, home: zone.home, workspaceID: zone.workspaceID })) }
      }),
    )
    .handle(
      "zone.create",
      Effect.fnUntraced(function* (ctx) {
        const name = ctx.payload.name.trim().toLowerCase()
        if (!zoneName.test(name) || name.includes("--"))
          return yield* Effect.fail(
            new InvalidRequestError({
              message: `Invalid zone name ${JSON.stringify(ctx.payload.name)}: use lowercase letters, digits and '-', at most 63 characters, no '--'.`,
              field: "name",
            }),
          )
        const created = yield* ZoneDaemon.create(name).pipe(
          Effect.mapError((error) =>
            error.message.includes("already exists")
              ? new ConflictError({ message: error.message, resource: name })
              : new InvalidRequestError({ message: error.message, field: "name" }),
          ),
        )
        return { data: { name: created.name, home: created.home, workspaceID: created.workspaceID } }
      }),
    ),
)
