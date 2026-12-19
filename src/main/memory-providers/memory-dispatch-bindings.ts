import type {
  MemoryScopePermissions,
  MemorySessionMcpConfig
} from '../../shared/memory-providers/memory-provider-schemas'
import { MemorySessionMcpConfigSchema } from '../../shared/memory-providers/memory-provider-schemas'
import { MemoryScopePermissionsSchema } from '../../shared/memory-providers/memory-scope-context-schema'
import type { MemoryProviderConfigRecord } from '../../shared/memory-providers/memory-provider-interface'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import {
  sanitizeDispatchBotConfig,
  sanitizeMcpUpstreamConfig
} from './memory-dispatch-binding-sanitize'

export type DispatchMemoryBindingRecord = {
  dispatchId: string
  runId: string
  botId: string
  worktreeId?: string
  projectKey: string
  projectName?: string
  repoRoot?: string
  permissions: MemoryScopePermissions
  providerId: string
  botConfig: MemoryProviderConfigRecord
  upstream: MemorySessionMcpConfig
}

const PERMISSION_VALUES = new Set(['rw', 'ro', 'none'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function parseBotConfig(raw: unknown): MemoryProviderConfigRecord | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(String(raw))
  } catch {
    return null
  }
  if (!isRecord(parsed)) {
    return null
  }
  const record: MemoryProviderConfigRecord = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (key && (typeof value === 'string' || typeof value === 'boolean')) {
      record[key] = value
    }
  }
  return record
}

export function concretePermissions(permissions: MemoryScopePermissions): boolean {
  return (
    PERMISSION_VALUES.has(permissions.botPrivate) &&
    PERMISSION_VALUES.has(permissions.botProject) &&
    PERMISSION_VALUES.has(permissions.projectShared) &&
    PERMISSION_VALUES.has(permissions.sessionScratch)
  )
}

export class DispatchMemoryBindings {
  private readonly bindings = new Map<string, DispatchMemoryBindingRecord>()

  constructor(private readonly getDb?: () => OrchestrationDbConnection | null) {}

  record(input: DispatchMemoryBindingRecord): void {
    if (this.bindings.has(input.dispatchId)) {
      return
    }
    const stored: DispatchMemoryBindingRecord = {
      ...input,
      permissions: { ...input.permissions },
      botConfig: sanitizeDispatchBotConfig(input.botConfig),
      upstream: sanitizeMcpUpstreamConfig(input.upstream)
    }
    this.bindings.set(input.dispatchId, stored)
    this.persist(stored)
  }

  get(dispatchId: string): DispatchMemoryBindingRecord | undefined {
    const existing = this.bindings.get(dispatchId)
    if (existing) {
      return existing
    }
    const loaded = this.load(dispatchId)
    if (loaded) {
      this.bindings.set(dispatchId, loaded)
    }
    return loaded
  }

  clear(): void {
    this.bindings.clear()
  }

  private persist(record: DispatchMemoryBindingRecord): void {
    try {
      const db = this.getDb?.()?.db
      if (!db) {
        return
      }
      db.prepare(
        `INSERT OR IGNORE INTO dispatch_memory_bindings (
          dispatch_id, run_id, bot_id, worktree_id, project_key, project_name, repo_root,
          permissions_json, provider_id, bot_config_json, upstream_json, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        record.dispatchId,
        record.runId,
        record.botId,
        record.worktreeId ?? null,
        record.projectKey,
        record.projectName ?? null,
        record.repoRoot ?? null,
        JSON.stringify(record.permissions),
        record.providerId,
        JSON.stringify(record.botConfig),
        JSON.stringify(record.upstream),
        Date.now()
      )
    } catch (error) {
      console.warn('[memory-providers] dispatch memory binding persistence failed:', error)
    }
  }

  private load(dispatchId: string): DispatchMemoryBindingRecord | undefined {
    try {
      const db = this.getDb?.()?.db
      if (!db) {
        return undefined
      }
      const raw = db
        .prepare(
          `SELECT dispatch_id, run_id, bot_id, worktree_id, project_key, project_name, repo_root,
            permissions_json, provider_id, bot_config_json, upstream_json
            FROM dispatch_memory_bindings WHERE dispatch_id = ?`
        )
        .get(dispatchId)
      if (!isRecord(raw)) {
        return undefined
      }
      const row = raw
      const runId = optionalString(row.run_id)
      const botId = optionalString(row.bot_id)
      const projectKey = optionalString(row.project_key)
      const providerId = optionalString(row.provider_id)
      if (!runId || !botId || !projectKey || !providerId) {
        return undefined
      }
      const permissions = MemoryScopePermissionsSchema.safeParse(
        JSON.parse(String(row.permissions_json))
      )
      const upstream = MemorySessionMcpConfigSchema.safeParse(JSON.parse(String(row.upstream_json)))
      const botConfig = parseBotConfig(row.bot_config_json)
      if (!permissions.success || !upstream.success || !botConfig) {
        return undefined
      }
      return {
        dispatchId,
        runId,
        botId,
        projectKey,
        permissions: permissions.data,
        providerId,
        botConfig: sanitizeDispatchBotConfig(botConfig),
        upstream: sanitizeMcpUpstreamConfig(upstream.data),
        ...(optionalString(row.worktree_id) ? { worktreeId: String(row.worktree_id) } : {}),
        ...(optionalString(row.project_name) ? { projectName: String(row.project_name) } : {}),
        ...(optionalString(row.repo_root) ? { repoRoot: String(row.repo_root) } : {})
      }
    } catch (error) {
      console.warn('[memory-providers] dispatch memory binding load failed:', error)
      return undefined
    }
  }
}
