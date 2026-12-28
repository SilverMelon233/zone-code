export * as DatabaseSchema from "./schema.js"

import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { SqlClient } from "effect/sql"
import { EffectDrizzleSqlite } from "./drizzle.js"
import schema from "./schema.gen.js"
import { MessageChain } from "../session/message-chain.js"

type Database = EffectDrizzleSqlite.EffectSQLiteDatabase & { readonly $client?: SqlClient.SqlClient }
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0]

export type Base = {
  up: (tx: Transaction) => Effect.Effect<void, unknown>
}

// Not serialized here: the Database layer holds a lock scoped to the database
// it is bootstrapping, since two instances over one file must not race.
export function apply(db: Database) {
  return Effect.gen(function* () {
    // ZoneCode owns the unprefixed table namespace. Embedders sharing this
    // database may own underscore-prefixed tables, which bootstrap ignores.
    const tables = yield* db.all<{ name: string }>(
      sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND substr(name, 1, 1) <> '_'`,
    )
    if (tables.some((table) => table.name === "session" || table.name === "session_v2")) {
      yield* upgradeLegacyZoneSchema(db, tables.map((table) => table.name))
      yield* MessageChain.ensure(db)
      return
    }
    if (tables.length > 0) return yield* Effect.die(new Error("Database is not empty and has no session table"))
    const started = Date.now()
    yield* Effect.logInfo("database schema bootstrap started")
    yield* db.transaction((tx) => schema.up(tx))
    yield* MessageChain.ensure(db)
    yield* Effect.logInfo("database schema bootstrap completed", { durationMs: Date.now() - started })
  })
}

/**
 * Older builds keyed saved permissions, artifacts and sessions by `project_id`. Upgrade those tables in place to the
 * zone schema, keeping sessions, so a pre-existing data directory keeps working after the project model was removed.
 */
function upgradeLegacyZoneSchema(db: Database, tableNames: readonly string[]) {
  return Effect.gen(function* () {
    const has = (name: string) => tableNames.includes(name)
    const columns = (name: string) =>
      db.all<{ name: string }>(sql`SELECT name FROM pragma_table_info(${name})`).pipe(
        Effect.map((rows) => new Set(rows.map((row) => row.name))),
      )

    // SQLite rewrites views and triggers that reference a renamed table, so a half-finished upgrade can leave them
    // pointing at the temporary `session_v2_legacy` name. Drop those so MessageChain and the search index rebuild them.
    const stale = yield* db.all<{ type: string; name: string }>(
      sql`SELECT type, name FROM sqlite_master WHERE type IN ('view', 'trigger') AND sql LIKE '%session_v2_legacy%'`,
    )
    for (const object of stale) yield* db.run(sql.raw(`DROP ${object.type === "view" ? "VIEW" : "TRIGGER"} IF EXISTS \`${object.name}\``))

    const permission = yield* columns("permission")
    const artifact = yield* columns("artifact")
    const session = yield* columns("session_v2")
    const legacyPermission = permission.has("project_id") && !permission.has("zone")
    const legacyArtifact = artifact.has("project_id") && !artifact.has("zone")
    const legacySession = session.has("project_id") || session.has("path")
    const legacyTables = ["project", "project_directory", "worktree", "env_secret"].filter(has)

    if (!legacyPermission && !legacyArtifact && !legacySession && legacyTables.length === 0) return

    yield* db.run("PRAGMA foreign_keys = OFF")
    yield* db
      .transaction((tx) =>
        Effect.gen(function* () {
          if (legacyPermission) {
            yield* tx.run("DROP TABLE IF EXISTS `permission`")
            yield* tx.run(`
              CREATE TABLE \`permission\` (
                \`id\` text PRIMARY KEY,
                \`zone\` text NOT NULL,
                \`action\` text NOT NULL,
                \`resource\` text NOT NULL,
                \`time_created\` integer NOT NULL,
                \`time_updated\` integer NOT NULL
              );
            `)
            yield* tx.run(
              "CREATE UNIQUE INDEX \`permission_zone_action_resource_idx\` ON \`permission\` (\`zone\`,\`action\`,\`resource\`);",
            )
          }

          if (legacyArtifact) {
            yield* tx.run("DROP TABLE IF EXISTS \`artifact\`")
            yield* tx.run(`
              CREATE TABLE \`artifact\` (
                \`id\` text PRIMARY KEY,
                \`zone\` text NOT NULL,
                \`session_id\` text,
                \`directory\` text NOT NULL,
                \`provider\` text NOT NULL,
                \`title\` text NOT NULL,
                \`entry\` text NOT NULL,
                \`url\` text NOT NULL,
                \`visibility\` text,
                \`destination\` text,
                \`manifest\` text DEFAULT '{"spa":false,"bindings":[],"crons":[]}' NOT NULL,
                \`receipt\` text,
                \`time_created\` integer NOT NULL,
                \`time_updated\` integer NOT NULL
              );
            `)
            yield* tx.run("CREATE INDEX \`artifact_zone_idx\` ON \`artifact\` (\`zone\`,\`time_updated\`);")
            yield* tx.run("CREATE INDEX \`artifact_session_idx\` ON \`artifact\` (\`session_id\`);")
          }

          if (legacySession) {
            for (const name of [
              "session_message_view_delete",
              "session_message_view_insert",
              "session_message_view_update",
              "session_search_session_insert",
              "session_search_session_update",
              "session_search_session_delete",
            ])
              yield* tx.run(sql.raw(`DROP TRIGGER IF EXISTS \`${name}\``))
            for (const name of ["session_message_view", "session_search_source"])
              yield* tx.run(sql.raw(`DROP VIEW IF EXISTS \`${name}\``))
            yield* tx.run("ALTER TABLE \`session_v2\` RENAME TO \`session_v2_legacy\`")
            yield* tx.run(`
              CREATE TABLE \`session_v2\` (
                \`id\` text PRIMARY KEY,
                \`workspace_id\` text,
                \`parent_id\` text,
                \`fork_session_id\` text,
                \`fork_boundary\` text,
                \`tip_id\` text,
                \`slug\` text NOT NULL,
                \`directory\` text NOT NULL,
                \`title\` text,
                \`version\` text NOT NULL,
                \`share_url\` text,
                \`summary_additions\` integer,
                \`summary_deletions\` integer,
                \`summary_files\` integer,
                \`summary_diffs\` text,
                \`metadata\` text,
                \`cost\` real DEFAULT 0 NOT NULL,
                \`tokens_input\` integer DEFAULT 0 NOT NULL,
                \`tokens_output\` integer DEFAULT 0 NOT NULL,
                \`tokens_reasoning\` integer DEFAULT 0 NOT NULL,
                \`tokens_cache_read\` integer DEFAULT 0 NOT NULL,
                \`tokens_cache_write\` integer DEFAULT 0 NOT NULL,
                \`revert\` text,
                \`permission\` text,
                \`agent\` text,
                \`model\` text,
                \`time_created\` integer NOT NULL,
                \`time_updated\` integer NOT NULL,
                \`time_busy\` integer,
                \`time_idle\` integer,
                \`time_viewed\` integer,
                \`idle_outcome\` text,
                \`time_compacting\` integer,
                \`time_archived\` integer,
                \`time_suspended\` integer,
                \`resume_attempts\` integer DEFAULT 0 NOT NULL,
                \`doorbell\` integer DEFAULT false NOT NULL
              );
            `)
            yield* tx.run(`
              INSERT INTO \`session_v2\` (
                id, workspace_id, parent_id, fork_session_id, fork_boundary, tip_id, slug, directory, title, version,
                share_url, summary_additions, summary_deletions, summary_files, summary_diffs, metadata, cost,
                tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, revert,
                permission, agent, model, time_created, time_updated, time_busy, time_idle, time_viewed, idle_outcome,
                time_compacting, time_archived, time_suspended, resume_attempts, doorbell
              )
              SELECT
                id, workspace_id, parent_id, fork_session_id, fork_boundary, tip_id, slug, directory, title, version,
                share_url, summary_additions, summary_deletions, summary_files, summary_diffs, metadata, cost,
                tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, revert,
                permission, agent, model, time_created, time_updated, time_busy, time_idle, time_viewed, idle_outcome,
                time_compacting, time_archived, time_suspended, resume_attempts, doorbell
              FROM \`session_v2_legacy\`;
            `)
            yield* tx.run("DROP TABLE \`session_v2_legacy\`")
            yield* tx.run("CREATE INDEX IF NOT EXISTS \`session_v2_workspace_idx\` ON \`session_v2\` (\`workspace_id\`);")
            yield* tx.run(
              "CREATE INDEX IF NOT EXISTS \`session_v2_parent_time_updated_idx\` ON \`session_v2\` (\`parent_id\`,\`time_updated\`);",
            )
            yield* tx.run(
              "CREATE INDEX IF NOT EXISTS \`session_v2_time_suspended_idx\` ON \`session_v2\` (\`time_suspended\`) WHERE \"session_v2\".\"time_suspended\" is not null;",
            )
            yield* tx.run(
              "CREATE INDEX IF NOT EXISTS \`session_v2_doorbell_idx\` ON \`session_v2\` (\`id\`) WHERE \"session_v2\".\"doorbell\" = 1;",
            )
          }

          for (const name of legacyTables) yield* tx.run(`DROP TABLE IF EXISTS \`${name}\``)
        }),
      )
      .pipe(Effect.orDie)
    yield* db.run("PRAGMA foreign_keys = ON")
  }).pipe(Effect.orDie)
}
