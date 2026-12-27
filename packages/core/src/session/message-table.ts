import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import type { SessionMessage } from "./message.js"
import type { SessionStored } from "./stored.js"
import type { SessionSchema } from "./schema.js"
import { Timestamps } from "../database/schema.sql.js"

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
type SessionMessageData = DistributiveOmit<
  Exclude<(typeof SessionMessage.Info)["Encoded"], { readonly type: "user" }> | (typeof SessionStored.User)["Encoded"],
  "type" | "id"
>

/**
 * Runtime handle for the session-scoped message view (`session_message_view`).
 * Drizzle's generated schema (`sql.ts`) models the physical node table and the view;
 * this table object is deliberately outside the `sql.ts` files drizzle-kit scans,
 * and points at the view so every read is scoped to the session's tip and every
 * write goes through the view's INSTEAD OF triggers.
 */
export const SessionMessageTable = sqliteTable("session_message_view", {
  id: text().$type<SessionMessage.ID>().primaryKey(),
  session_id: text().$type<SessionSchema.ID>().notNull(),
  prev_id: text().$type<SessionMessage.ID>(),
  type: text().$type<SessionMessage.Type>().notNull(),
  seq: integer().notNull(),
  ...Timestamps,
  data: text({ mode: "json" }).notNull().$type<SessionMessageData>(),
})
