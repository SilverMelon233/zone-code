import { Agent } from "@zonecode/schema/agent"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ZoneQuery, zoneQueryOpenApi, ZoneResponse } from "./query.js"
import { AgentNotFoundError } from "../errors.js"

export const AgentGroup = HttpApiGroup.make("server.agent")
  .add(
    HttpApiEndpoint.get("agent.list", "/api/agent", {
      query: ZoneQuery,
      success: ZoneResponse(Schema.Array(Agent.Info)),
    })
      .annotateMerge(zoneQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "agent.list",
          summary: "List agents",
          description: "Retrieve currently registered agents.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("agent.get", "/api/agent/:agentID", {
      params: { agentID: Agent.ID },
      query: ZoneQuery,
      success: ZoneResponse(Agent.Info),
      error: AgentNotFoundError,
    })
      .annotateMerge(zoneQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "agent.get",
          summary: "Get agent",
          description: "Retrieve a single currently registered agent.",
        }),
      ),
  )
  .annotateMerge(OpenApi.annotations({ title: "agent" }))
