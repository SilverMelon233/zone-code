export * as ConnectTicket from "./connect-ticket.js"

import { Schema } from "effect"
import { PositiveInt } from "./schema.js"

export const ConnectToken = Schema.Struct({
  ticket: Schema.String,
  expires_in: PositiveInt,
}).annotate({ identifier: "ConnectTicket.ConnectToken" })
export interface ConnectToken extends Schema.Schema.Type<typeof ConnectToken> {}
