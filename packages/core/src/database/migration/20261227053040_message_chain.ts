import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261227053040_message_chain",
  foreignKeys: false,
  statements: [
    // Any session_search* triggers/views depend on session_message/session_v2; drop them so
    // rebuilding those tables with legacy_alter_table on/off cannot orphan or fail on them.
    // SessionSearchIndex.ensure recreates and rebuilds them on the next startup.
    `DROP TRIGGER IF EXISTS \`session_search_message_insert\`;`,
    `DROP TRIGGER IF EXISTS \`session_search_message_update\`;`,
    `DROP TRIGGER IF EXISTS \`session_search_message_delete\`;`,
    `DROP TRIGGER IF EXISTS \`session_search_part_insert\`;`,
    `DROP TRIGGER IF EXISTS \`session_search_part_update\`;`,
    `DROP TRIGGER IF EXISTS \`session_search_part_delete\`;`,
    `DROP TRIGGER IF EXISTS \`session_search_session_insert\`;`,
    `DROP TRIGGER IF EXISTS \`session_search_session_update\`;`,
    `DROP TRIGGER IF EXISTS \`session_search_session_delete\`;`,
    `DROP VIEW IF EXISTS \`session_search_source\`;`,
    `ALTER TABLE \`session_message\` ADD \`prev_id\` text;`,
    `ALTER TABLE \`session_v2\` ADD \`tip_id\` text;`,
    `
        CREATE TABLE \`__new_session_message\` (
          \`id\` text PRIMARY KEY,
          \`session_id\` text NOT NULL,
          \`prev_id\` text,
          \`type\` text NOT NULL,
          \`seq\` integer NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          \`data\` text NOT NULL
        );
      `,
    `INSERT INTO \`__new_session_message\`(\`id\`, \`session_id\`, \`type\`, \`seq\`, \`time_created\`, \`time_updated\`, \`data\`) SELECT \`id\`, \`session_id\`, \`type\`, \`seq\`, \`time_created\`, \`time_updated\`, \`data\` FROM \`session_message\`;`,
    `DROP TABLE \`session_message\`;`,
    `ALTER TABLE \`__new_session_message\` RENAME TO \`session_message\`;`,
    `
        CREATE TABLE \`__new_session_part\` (
          \`message_id\` text NOT NULL,
          \`session_id\` text NOT NULL,
          \`ordinal\` integer NOT NULL,
          \`type\` text NOT NULL,
          \`call_id\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          \`data\` text NOT NULL,
          CONSTRAINT \`session_part_pk\` PRIMARY KEY(\`message_id\`, \`ordinal\`)
        );
      `,
    `INSERT INTO \`__new_session_part\`(\`message_id\`, \`session_id\`, \`ordinal\`, \`type\`, \`call_id\`, \`time_created\`, \`time_updated\`, \`data\`) SELECT \`message_id\`, \`session_id\`, \`ordinal\`, \`type\`, \`call_id\`, \`time_created\`, \`time_updated\`, \`data\` FROM \`session_part\`;`,
    `DROP TABLE \`session_part\`;`,
    `ALTER TABLE \`__new_session_part\` RENAME TO \`session_part\`;`,
    `DROP INDEX IF EXISTS \`session_message_session_time_created_id_idx\`;`,
    `CREATE UNIQUE INDEX \`session_message_session_seq_idx\` ON \`session_message\` (\`session_id\`,\`seq\`);`,
    `CREATE INDEX \`session_message_prev_id_idx\` ON \`session_message\` (\`prev_id\`);`,
    `CREATE INDEX \`session_message_session_type_seq_idx\` ON \`session_message\` (\`session_id\`,\`type\`,\`seq\`);`,
    `CREATE INDEX \`session_message_time_created_idx\` ON \`session_message\` (\`time_created\`);`,
    `CREATE INDEX \`session_part_session_message_idx\` ON \`session_part\` (\`session_id\`,\`message_id\`,\`ordinal\`);`,

    // Backfill the chain: each message points at the previous message of its origin session.
    `UPDATE \`session_message\` SET \`prev_id\` = (
       SELECT p.\`id\` FROM \`session_message\` AS p
       WHERE p.\`session_id\` = \`session_message\`.\`session_id\` AND p.\`seq\` < \`session_message\`.\`seq\`
       ORDER BY p.\`seq\` DESC LIMIT 1
     )`,
    `UPDATE \`session_v2\` SET \`tip_id\` = (
       SELECT m.\`id\` FROM \`session_message\` AS m
       WHERE m.\`session_id\` = \`session_v2\`.\`id\`
       ORDER BY m.\`seq\` DESC LIMIT 1
     )`,
    // The messages visible to a session: the prev_id chain reachable from its tip.
    `CREATE VIEW \`session_message_view\` AS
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
    // The view is the session-scoped chain; writes through it go to the node table.
    `CREATE TRIGGER IF NOT EXISTS \`session_message_chain_link\` AFTER INSERT ON \`session_message\` BEGIN
     UPDATE \`session_message\`
     SET \`prev_id\` = (
       SELECT p.\`id\` FROM \`session_message\` p
       WHERE p.\`session_id\` = NEW.\`session_id\` AND p.\`seq\` < NEW.\`seq\`
       ORDER BY p.\`seq\` DESC LIMIT 1
     )
     WHERE \`id\` = NEW.\`id\` AND \`prev_id\` IS NULL
       AND EXISTS (SELECT 1 FROM \`session_message\` p WHERE p.\`session_id\` = NEW.\`session_id\` AND p.\`seq\` < NEW.\`seq\`);
     UPDATE \`session_v2\`
     SET \`tip_id\` = NEW.\`id\`
     WHERE \`id\` = NEW.\`session_id\`
       AND (\`tip_id\` IS NULL OR (SELECT \`seq\` FROM \`session_message\` WHERE \`id\` = \`session_v2\`.\`tip_id\`) <= NEW.\`seq\`);
   END`,
    `CREATE TRIGGER \`session_message_view_insert\` INSTEAD OF INSERT ON \`session_message_view\` BEGIN
        INSERT INTO \`session_message\` (\`id\`, \`session_id\`, \`prev_id\`, \`type\`, \`seq\`, \`time_created\`, \`time_updated\`, \`data\`)
        SELECT NEW.\`id\`, NEW.\`session_id\`,
               COALESCE(NEW.\`prev_id\`, (SELECT \`tip_id\` FROM \`session_v2\` WHERE \`id\` = NEW.\`session_id\`)),
               NEW.\`type\`,
               COALESCE(NEW.\`seq\`, (SELECT p.\`seq\` + 1 FROM \`session_message\` p WHERE p.\`id\` = COALESCE(NEW.\`prev_id\`, (SELECT \`tip_id\` FROM \`session_v2\` WHERE \`id\` = NEW.\`session_id\`))), 1),
               COALESCE(NEW.\`time_created\`, CAST(strftime('%s','now') AS INTEGER) * 1000),
               COALESCE(NEW.\`time_updated\`, CAST(strftime('%s','now') AS INTEGER) * 1000),
               NEW.\`data\`;
        UPDATE \`session_v2\` SET \`tip_id\` = NEW.\`id\` WHERE \`id\` = NEW.\`session_id\` AND NEW.\`prev_id\` IS NULL;
      END`,
    `CREATE TRIGGER \`session_message_view_update\` INSTEAD OF UPDATE ON \`session_message_view\` BEGIN
       UPDATE \`session_message\`
       SET \`type\` = NEW.\`type\`, \`data\` = NEW.\`data\`, \`time_updated\` = COALESCE(NEW.\`time_updated\`, \`time_updated\`)
       WHERE \`id\` = OLD.\`id\`;
     END`,
    `CREATE TRIGGER \`session_message_view_delete\` INSTEAD OF DELETE ON \`session_message_view\` BEGIN
       DELETE FROM \`session_part\` WHERE \`message_id\` = OLD.\`id\`;
       DELETE FROM \`session_message\` WHERE \`id\` = OLD.\`id\`;
       UPDATE \`session_message\` SET \`prev_id\` = OLD.\`prev_id\` WHERE \`prev_id\` = OLD.\`id\`;
       UPDATE \`session_v2\`
       SET \`tip_id\` = OLD.\`prev_id\`
       WHERE \`id\` = OLD.\`session_id\` AND \`tip_id\` = OLD.\`id\`;
     END`,
  ],
}

export default migration
