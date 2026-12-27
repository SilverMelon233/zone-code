import { ZoneDaemon } from "@zonecode/core/zone/client"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

export const ZoneHandler = HttpApiBuilder.group(Api, "server.zone", (handlers) =>
  handlers.handle(
    "zone.list",
    Effect.fnUntraced(function* () {
      const list = yield* ZoneDaemon.zones().pipe(Effect.orElseSucceed(() => []))
      return { data: list.map((zone) => ({ name: zone.name, home: zone.home, workspaceID: zone.workspaceID })) }
    }),
  ),
)
