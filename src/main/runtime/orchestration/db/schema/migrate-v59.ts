import type { OrchestrationDb } from '../orchestration-db'

export const DISPATCH_MEMORY_BINDINGS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS dispatch_memory_bindings (
  dispatch_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  worktree_id TEXT,
  project_key TEXT NOT NULL,
  project_name TEXT,
  repo_root TEXT,
  permissions_json TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  bot_config_json TEXT NOT NULL,
  upstream_json TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
)
`

/** Persist trusted dispatch memory bindings so dispatch tools survive a restart. */
export function migrateV59(this: OrchestrationDb, current: number): void {
  if (current >= 59) {
    return
  }
  this.db.exec(DISPATCH_MEMORY_BINDINGS_SCHEMA_SQL)
}
