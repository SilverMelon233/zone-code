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

function upgradeLegacyZoneSchema(db: Database, tableNames: readonly string[]) {
  return Effect.gen(function* () {
    const has = (name: string) => tableNames.includes(name)
    const columns = (name: string) =>
      db.all<{ name: string }>(sql`SELECT name FROM pragma_table_info(${name})`).pipe(
        Effect.map((rows) => new Set(rows.map((row) => row.name))),
      )

    const permission = yield* columns("permission")
    const artifact = yield* columns("artifact")
    const session = yield* columns("session_v2")
    const legacyPermission = permission.has("project_id") && !permission.has("zone")
    const legacyArtifact = artifact.has("project_id") && !artifact.has("zone")
    const legacySession = session.has("project_id") || session.has("path")
    const legacyTables = ["project", "project_directory", "worktree", "env_secret"].filter(has)

    // SQLite rewrites views and triggers that mention a renamed table, and a half-finished upgrade can leave them
    // pointing at a temporary name. Drop every view and trigger that mentions `session_v2`; MessageChain and the
    // search index recreate the ones they own below and on their next ensure.
    const dependents = yield* db.all<{ type: string; name: string }>(
      sql`SELECT type, name FROM sqlite_master WHERE type IN ('view', 'trigger') AND (sql LIKE '%session_v2%' OR sql LIKE '%session_search_source%' OR sql LIKE '%session_message_view%')`,
    )
    for (const object of dependents)
      yield* db.run(sql.raw(`DROP ${object.type === "view" ? "VIEW" : "TRIGGER"} IF EXISTS \`${object.name}\``))

    // A table renamed by an older upgrade had its name rewritten into every foreign key that referenced it. Rebuild
    // those tables from their SQL with the name restored; views and triggers were dropped above and come back by
    // their owners.
    const broken = yield* db.all<{ name: string; sql: string }>(
      sql`SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql LIKE '%session_v2_legacy%'`,
    )
    if (broken.length > 0) {
      yield* db.run("PRAGMA foreign_keys = OFF")
      yield* db
        .transaction((tx) =>
          Effect.gen(function* () {
            for (const table of broken) {
              const fixed = table.sql.replaceAll("session_v2_legacy", "session_v2")
              const temporary = `${table.name}__repair`
              const create = fixed.replace(/^CREATE TABLE [`"]?[^`"]+[`"]?/i, `CREATE TABLE \`${temporary}\``)
              const indexes = yield* tx.all<{ sql: string | null }>(
                sql`SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ${table.name} AND sql IS NOT NULL`,
              )
              yield* tx.run(sql.raw(create))
              yield* tx.run(sql.raw(`INSERT INTO \`${temporary}\` SELECT * FROM \`${table.name}\``))
              yield* tx.run(sql.raw(`DROP TABLE \`${table.name}\``))
              yield* tx.run(sql.raw(`ALTER TABLE \`${temporary}\` RENAME TO \`${table.name}\``))
              for (const index of indexes) if (index.sql) yield* tx.run(sql.raw(index.sql))
            }
          }),
        )
        .pipe(Effect.orDie)
      yield* db.run("PRAGMA foreign_keys = ON")
    }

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
            yield* tx.run("PRAGMA legacy_alter_table = ON")
            yield* tx.run("ALTER TABLE \`session_v2\` RENAME TO \`session_v2_old\`")
            yield* tx.run("PRAGMA legacy_alter_table = OFF")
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
              FROM \`session_v2_old\`;
            `)
            yield* tx.run("DROP TABLE \`session_v2_old\`")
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

          for (const name of legacyTables) yield* tx.run(sql.raw(`DROP TABLE IF EXISTS \`${name}\``))
        }),
      )
      .pipe(Effect.orDie)
    yield* db.run("PRAGMA foreign_keys = ON")
  }).pipe(Effect.orDie)
}
