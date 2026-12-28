import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ConflictError, InvalidRequestError } from "../errors.js"

/** A zone zone-daemon serves: its name, root directory (`/home/<zone>`) and resource limits. */
export const ZoneInfo = Schema.Struct({
  name: Schema.String,
  home: Schema.String,
  workspaceID: Schema.String,
  /** Memory limit in bytes (0 = unlimited). */
  memoryMax: Schema.Number,
  /** CPU limit in cores (0 = unlimited). */
  cpuMax: Schema.Number,
  /** Process/thread limit (0 = unlimited). */
  pidsMax: Schema.Number,
  /** Optional per-zone HTTP(S) proxy URL (empty = none). */
  proxy: Schema.String,
}).annotate({ identifier: "Zone.Info" })
export interface ZoneInfo extends Schema.Schema.Type<typeof ZoneInfo> {}

const ZoneLimitsInput = {
  memoryMax: Schema.Number.pipe(Schema.optional).annotate({ description: "Memory limit in bytes (0 = unlimited)." }),
  cpuMax: Schema.Number.pipe(Schema.optional).annotate({ description: "CPU limit in cores (0 = unlimited)." }),
  pidsMax: Schema.Number.pipe(Schema.optional).annotate({ description: "Process/thread limit (0 = unlimited)." }),
}

const ZoneProxyInput = {
  proxy: Schema.String.annotate({
    description: "Optional HTTP(S) or SOCKS proxy URL for this zone; empty string clears it.",
  }),
}


export const ZoneGroup = HttpApiGroup.make("server.zone")
  .add(
    HttpApiEndpoint.get("zone.list", "/api/zone", {
      success: Schema.Struct({ data: Schema.Array(ZoneInfo) }),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "zone.list",
        summary: "List zones",
        description:
          "List the zones zone-daemon serves with their resource limits. A zone is a workspace (wrk_zone_<zone>) with root /home/<zone>; the frontend uses the first one as its default location.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("zone.create", "/api/zone", {
      payload: Schema.Struct({
        name: Schema.String.annotate({
          description: "Zone name: lowercase letters, digits and '-', at most 63 characters, no '--'.",
        }),
        ...ZoneLimitsInput,
        proxy: Schema.String.pipe(Schema.optional).annotate({
          description: "Optional HTTP(S) or SOCKS proxy URL for this zone.",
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
  .add(
    HttpApiEndpoint.patch("zone.updateLimits", "/api/zone/:name/limits", {
      params: { name: Schema.String },
      payload: Schema.Struct(ZoneLimitsInput),
      success: Schema.Struct({ data: ZoneInfo }),
      error: [InvalidRequestError, ConflictError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "zone.updateLimits",
        summary: "Update zone limits",
        description:
          "Change a zone's memory (bytes), CPU (cores) and PID limits at runtime through zone-daemon's cgroup v2 controls.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.patch("zone.updateProxy", "/api/zone/:name/proxy", {
      params: { name: Schema.String },
      payload: Schema.Struct(ZoneProxyInput),
      success: Schema.Struct({ data: ZoneInfo }),
      error: [InvalidRequestError, ConflictError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "zone.updateProxy",
        summary: "Update zone proxy",
        description: "Set or clear the optional HTTP(S)/SOCKS proxy URL for a single zone.",
      }),
    ),
  )
  .annotateMerge(OpenApi.annotations({ title: "zone", description: "Zone routes." }))
