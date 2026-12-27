export * as ConfigZoneDaemon from "./zone-daemon.js"

import { Schema } from "effect"
import { optional } from "../schema.js"

/**
 * zone-daemon connection. All zonecode zone configuration lives in
 * `~/.config/zonecode/zonecode.jsonc` under `zone_daemon`; no environment variables are read.
 */
export class Info extends Schema.Class<Info>("ConfigZoneDaemon.Info")({
  url: Schema.String.pipe(optional).annotate({
    description:
      "Base URL of the zone-daemon HTTP API that serves every zone (for example `http://10.200.0.1:8080` or `http://zone-daemon.sandbox.svc:8080`). Defaults to `http://10.200.0.1:8080`.",
  }),
  token: Schema.String.pipe(optional).annotate({
    description: "Bearer token for the zone-daemon HTTP API (matches `zone_daemon.token` in the daemon's config).",
  }),
}) {}
