export * as ConfigZoneAgents from "./zone-agents.js"

import { Schema } from "effect"
import { optional } from "../schema.js"

/**
 * Zone agent endpoints and credentials. All zonecode agent configuration lives in
 * `~/.config/zonecode/zonecode.jsonc` under `zone_agents`; no environment variables are read.
 */
export class Info extends Schema.Class<Info>("ConfigZoneAgents.Info")({
  dir: Schema.String.pipe(optional).annotate({
    description:
      "Directory holding per-agent Unix sockets and bearer token files (`<name>.sock`, `<name>.token`). Defaults to `/root/zones/agents`.",
  }),
  url: Schema.String.pipe(optional).annotate({
    description:
      "WebSocket URL template for remote agents; `{zone}` is replaced by the agent name (for example `wss://agent.{zone}.sandbox.example.com`). Takes precedence over the Unix socket directory unless the agent is listed in `agents`.",
  }),
  token: Schema.String.pipe(optional).annotate({
    description: "Bearer token used for every remote agent endpoint. Per-agent tokens in `<dir>/<name>.token` are used when omitted.",
  }),
  token_dir: Schema.String.pipe(optional).annotate({
    description: "Directory holding `<name>.token` bearer token files. Defaults to `dir`.",
  }),
  agents: Schema.Record(Schema.String, Schema.String).pipe(optional).annotate({
    description:
      "Per-agent overrides: agent name to Unix socket path (`/path/to.sock`) or WebSocket URL (`wss://...`). Wins over `url` and `dir`.",
  }),
}) {}
