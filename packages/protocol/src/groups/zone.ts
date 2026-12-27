import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ConflictError, InvalidRequestError } from "../errors.js"

/** A zone zone-daemon serves: its name and root directory (`/home/<zone>`). */
export const ZoneInfo = Schema.Struct({
  name: Schema.String,
  home: Schema.String,
  workspaceID: Schema.String,
}).annotate({ identifier: "Zone.Info" })
export interface ZoneInfo extends Schema.Schema.Type<typeof ZoneInfo> {}

export const ZoneGroup = HttpApiGroup.make("server.zone")
  .add(
    HttpApiEndpoint.get("zone.list", "/api/zone", {
      success: Schema.Struct({ data: Schema.Array(ZoneInfo) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "zone.list",
        summary: "List zones",
        description:
          "List the zones zone-daemon serves. A zone is a workspace (wrk_zone_<zone>) with root /home/<zone>; the frontend uses the first one as its default location.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("zone.create", "/api/zone", {
      payload: Schema.Struct({
        name: Schema.String.annotate({
          description: "Zone name: lowercase letters, digits and '-', at most 63 characters, no '--'.",
        }),
      }),
      success: Schema.Struct({ data: ZoneInfo }),
      error: [InvalidRequestError, ConflictError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "zone.create",
        summary: "Create zone",
        description:
          "Create a new zone through zone-daemon and return it. Each project is its own zone rooted at /home/<name>.",
      }),
    ),
  )
  .annotateMerge(OpenApi.annotations({ title: "zone", description: "Zone routes." }))
