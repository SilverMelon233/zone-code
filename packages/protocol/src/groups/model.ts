import { Model } from "@zonecode/schema/model"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ServiceUnavailableError } from "../errors.js"

const ListQuery = Schema.Struct({
  types: Schema.optional(Schema.ArrayEnsure(Model.Type)).annotate({
    description: "Only list models of these types. Defaults to chat, the only type offered for sessions.",
  }),
})

export const ModelGroup = HttpApiGroup.make("server.model")
  .add(
    HttpApiEndpoint.get("model.list", "/api/model", {
      query: ListQuery,
      success: Schema.Array(Model.Info),
      error: ServiceUnavailableError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "model.list",
        summary: "List models",
        description:
          "Retrieve the current snapshot of available models of the requested types, chat by default, ordered by release date within each type. The snapshot may precede initial plugin settlement.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("model.default", "/api/model/default", {
      success: Schema.UndefinedOr(Model.Info),
      error: ServiceUnavailableError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "model.default",
        summary: "Get default model",
        description: "Retrieve the model used when a session has no explicit model selection.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "model",
      description: "Global model routes.",
    }),
  )
