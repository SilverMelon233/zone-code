import { Schema } from "effect"
import { OpenApi } from "effect/http-api"
import { Location } from "@zonecode/schema/location"

export const ZoneQuery = Schema.Struct({
  zone: Schema.optional(Schema.String).annotate({
    description: "Zone to run the request in, for example zone001.",
  }),
}).annotate({ identifier: "ZoneQuery" })

export const zoneQueryOpenApi = OpenApi.annotations({
  transform: (operation) => operation,
})

export const ZoneResponse = Location.response
