import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261228024840_drop_automation",
  statements: [
    `DROP INDEX IF EXISTS \`automation_project_idx\`;`,
    `DROP INDEX IF EXISTS \`automation_session_idx\`;`,
    `DROP INDEX IF EXISTS \`automation_active_idx\`;`,
    `DROP TABLE \`automation\`;`,
  ],
}

export default migration
