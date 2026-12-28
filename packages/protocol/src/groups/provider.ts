import { Provider } from "@zonecode/schema/provider"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ProviderNotFoundError, ServiceUnavailableError } from "../errors.js"

export const ProviderGroup = HttpApiGroup.make("server.provider")
  .add(
    HttpApiEndpoint.get("provider.list", "/api/provider", {
      success: Schema.Array(Provider.Info),
      error: ServiceUnavailableError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "provider.list",
        summary: "List providers",
        description: "Retrieve active AI providers so clients can show provider availability and configuration.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("provider.get", "/api/provider/:providerID", {
      params: { providerID: Provider.ID },
      success: Provider.Info,
      error: [ProviderNotFoundError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "provider.get",
        summary: "Get provider",
        description: "Retrieve a single AI provider so clients can inspect its availability and endpoint settings.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "provider",
      description: "Global provider routes.",
    }),
  )
