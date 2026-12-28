import { Command } from "@zonecode/schema/command"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ZoneQuery, zoneQueryOpenApi, ZoneResponse } from "./query.js"

export const CommandGroup = HttpApiGroup.make("server.command")
  .add(
    HttpApiEndpoint.get("command.list", "/api/command", {
      query: ZoneQuery,
      success: ZoneResponse(Schema.Array(Command.Info)),
    })
      .annotateMerge(zoneQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "command.list",
          summary: "List commands",
          description: "Retrieve currently registered commands.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "command",
      description: "Experimental command routes.",
    }),
  )
