import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database.js"

type Db = Pick<Database.Interface["db"], "run">

/**
 * SQL objects that turn `session_message` (one physical row per message node, linked by
 * `prev_id`) into a per-session history: `session_message_view` exposes the chain reachable
 * from `session_v2.tip_id`, and its INSTEAD OF triggers keep node writes and tips in step.
 *
 * Shared by the migration (existing databases) and `ensure` (fresh bootstrap).
 */
export const statements = [
  `CREATE VIEW IF NOT EXISTS \`session_message_view\` AS
   SELECT s.id AS session_id, m.id, m.prev_id, m.type, m.seq, m.time_created, m.time_updated, m.data
   FROM session_v2 s JOIN session_message m ON m.id IN (
     WITH RECURSIVE chain(id, depth) AS (
       SELECT s.tip_id, 0 WHERE s.tip_id IS NOT NULL
       UNION ALL
       SELECT p.prev_id, c.depth + 1 FROM chain c JOIN session_message p ON p.id = c.id
       WHERE c.depth < 100000 AND p.prev_id IS NOT NULL
     )
     SELECT id FROM chain
   )`,
  `CREATE TRIGGER IF NOT EXISTS \`session_message_view_insert\` INSTEAD OF INSERT ON \`session_message_view\` BEGIN
     INSERT INTO \`session_message\` (\`id\`, \`session_id\`, \`prev_id\`, \`type\`, \`seq\`, \`time_created\`, \`time_updated\`, \`data\`)
        SELECT NEW.\`id\`, NEW.\`session_id\`,
               COALESCE(NEW.\`prev_id\`, (SELECT \`tip_id\` FROM \`session_v2\` WHERE \`id\` = NEW.\`session_id\`)),
               NEW.\`type\`,
               CASE WHEN NEW.\`seq\` IS NOT NULL AND NEW.\`seq\` > 0 AND (COALESCE(NEW.\`prev_id\`, (SELECT \`tip_id\` FROM \`session_v2\` WHERE \`id\` = NEW.\`session_id\`)) IS NULL OR NEW.\`seq\` > (SELECT p.\`seq\` FROM \`session_message\` p WHERE p.\`id\` = COALESCE(NEW.\`prev_id\`, (SELECT \`tip_id\` FROM \`session_v2\` WHERE \`id\` = NEW.\`session_id\`)))) THEN NEW.\`seq\` ELSE COALESCE((SELECT p.\`seq\` + 1 FROM \`session_message\` p WHERE p.\`id\` = COALESCE(NEW.\`prev_id\`, (SELECT \`tip_id\` FROM \`session_v2\` WHERE \`id\` = NEW.\`session_id\`))), 1) END,
               COALESCE(NEW.\`time_created\`, CAST(strftime('%s','now') AS INTEGER) * 1000),
               COALESCE(NEW.\`time_updated\`, CAST(strftime('%s','now') AS INTEGER) * 1000),
               NEW.\`data\`;
        UPDATE \`session_v2\` SET \`tip_id\` = NEW.\`id\` WHERE \`id\` = NEW.\`session_id\` AND NEW.\`prev_id\` IS NULL;
      END`,
  `CREATE TRIGGER IF NOT EXISTS \`session_message_view_update\` INSTEAD OF UPDATE ON \`session_message_view\` BEGIN
     UPDATE \`session_message\`
     SET \`type\` = NEW.\`type\`, \`data\` = NEW.\`data\`, \`time_updated\` = COALESCE(NEW.\`time_updated\`, \`time_updated\`)
     WHERE \`id\` = OLD.\`id\`;
   END`,
  `CREATE TRIGGER IF NOT EXISTS \`session_message_view_delete\` INSTEAD OF DELETE ON \`session_message_view\` BEGIN
     DELETE FROM \`session_message\` WHERE \`id\` = OLD.\`id\`;
     UPDATE \`session_message\` SET \`prev_id\` = OLD.\`prev_id\` WHERE \`prev_id\` = OLD.\`id\`;
     UPDATE \`session_v2\` SET \`tip_id\` = OLD.\`prev_id\`
     WHERE \`id\` = OLD.\`session_id\` AND \`tip_id\` = OLD.\`id\`;
   END`,
] as const

export * as MessageChain from "./message-chain.js"

export const ensure = (db: Db) =>
  Effect.forEach(statements, (statement) => db.run(sql.raw(statement)).pipe(Effect.orDie), { discard: true })

export const dropSearchObjects = [
  `DROP TRIGGER IF EXISTS \`session_search_message_insert\``,
  `DROP TRIGGER IF EXISTS \`session_search_message_update\``,
  `DROP TRIGGER IF EXISTS \`session_search_message_delete\``,
  `DROP TRIGGER IF EXISTS \`session_search_part_insert\``,
  `DROP TRIGGER IF EXISTS \`session_search_part_update\``,
  `DROP TRIGGER IF EXISTS \`session_search_part_delete\``,
  `DROP TRIGGER IF EXISTS \`session_search_session_insert\``,
  `DROP TRIGGER IF EXISTS \`session_search_session_update\``,
  `DROP TRIGGER IF EXISTS \`session_search_session_delete\``,
  `DROP VIEW IF EXISTS \`session_search_source\``,
] as const
