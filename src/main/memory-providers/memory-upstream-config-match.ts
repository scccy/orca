import type {
  MemoryScopePermissions,
  MemorySessionMcpConfig
} from '../../shared/memory-providers/memory-provider-schemas'

export function hasAnyMemoryPermission(permissions: MemoryScopePermissions): boolean {
  return (
    permissions.botPrivate !== 'none' ||
    permissions.botProject !== 'none' ||
    permissions.projectShared !== 'none' ||
    permissions.sessionScratch !== 'none'
  )
}

function sameRecord(a?: Record<string, string>, b?: Record<string, string>): boolean {
  const aKeys = Object.keys(a ?? {}).sort()
  const bKeys = Object.keys(b ?? {}).sort()
  return (
    aKeys.length === bKeys.length &&
    aKeys.every((key, index) => key === bKeys[index] && a?.[key] === b?.[key])
  )
}

export function sameMcpUpstreamConfig(
  current: MemorySessionMcpConfig,
  granted: MemorySessionMcpConfig
): boolean {
  return (
    current.transport === granted.transport &&
    current.url === granted.url &&
    current.command === granted.command &&
    JSON.stringify(current.args ?? []) === JSON.stringify(granted.args ?? []) &&
    sameRecord(current.env, granted.env) &&
    sameRecord(current.headers, granted.headers)
  )
}
