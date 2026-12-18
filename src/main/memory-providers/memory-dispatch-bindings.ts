import type {
  MemoryScopePermissions,
  MemorySessionMcpConfig
} from '../../shared/memory-providers/memory-provider-schemas'
import type { MemoryProviderConfigRecord } from '../../shared/memory-providers/memory-provider-interface'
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

  record(input: DispatchMemoryBindingRecord): void {
    if (this.bindings.has(input.dispatchId)) {
      return
    }
    this.bindings.set(input.dispatchId, {
      ...input,
      permissions: { ...input.permissions },
      botConfig: sanitizeDispatchBotConfig(input.botConfig),
      upstream: sanitizeMcpUpstreamConfig(input.upstream)
    })
  }

  get(dispatchId: string): DispatchMemoryBindingRecord | undefined {
    return this.bindings.get(dispatchId)
  }

  clear(): void {
    this.bindings.clear()
  }
}
