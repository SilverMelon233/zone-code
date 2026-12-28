import { WebSearch } from "@zonecode/schema/websearch"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { InvalidRequestError, ServiceUnavailableError } from "../errors.js"
import { ZoneQuery, zoneQueryOpenApi, ZoneResponse } from "./query.js"

export const WebSearchGroup = HttpApiGroup.make("server.websearch")
  .add(
    HttpApiEndpoint.get("websearch.providers", "/api/websearch/provider", {
      query: ZoneQuery,
      success: ZoneResponse(Schema.Array(WebSearch.Provider)),
      error: ServiceUnavailableError,
    })
      .annotateMerge(zoneQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "websearch.providers",
          summary: "List web search providers",
          description: "Return the registered web search providers.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("websearch.query", "/api/websearch", {
      query: ZoneQuery,
      payload: Schema.Struct(WebSearch.Input.fields),
      success: ZoneResponse(WebSearch.Response),
      error: [InvalidRequestError, ServiceUnavailableError],
    })
      .annotateMerge(zoneQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "websearch.query",
          summary: "Search the web",
          description:
            "Run one web search through the selected provider. Specify a provider to override the configured default.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "websearch",
      description: "Location-scoped web search routes.",
    }),
  )
