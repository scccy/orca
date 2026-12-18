import type {
  MemoryProviderPrBotAuthorization,
  PersistedConfigFile
} from './memory-provider-config-schema'

export class MemoryProviderPrBotConflictError extends Error {}

export function listPrBotAuthorizationsFromFile(
  file: PersistedConfigFile
): MemoryProviderPrBotAuthorization[] {
  return Object.entries(file.prBots ?? {})
    .map(([botId, record]) => ({
      botId,
      projectKey: record.projectKey,
      grantedAt: record.grantedAt,
      ...(record.updatedAt !== undefined ? { updatedAt: record.updatedAt } : {})
    }))
    .sort((left, right) => left.botId.localeCompare(right.botId))
}

export function getPrBotAuthorizationFromFile(
  file: PersistedConfigFile,
  botId: string
): MemoryProviderPrBotAuthorization | null {
  const record = file.prBots?.[botId]
  if (!record) {
    return null
  }
  return {
    botId,
    projectKey: record.projectKey,
    grantedAt: record.grantedAt,
    ...(record.updatedAt !== undefined ? { updatedAt: record.updatedAt } : {})
  }
}

export function grantPrBotProjectInFile(
  file: PersistedConfigFile,
  botId: string,
  projectKey: string
): { created: boolean; authorization: MemoryProviderPrBotAuthorization } {
  const existing = file.prBots?.[botId]
  if (existing && existing.projectKey !== projectKey) {
    throw new MemoryProviderPrBotConflictError(
      `PRBot "${botId}" is already authorized for another project`
    )
  }
  const now = Date.now()
  const record = existing
    ? { projectKey: existing.projectKey, grantedAt: existing.grantedAt, updatedAt: now }
    : { projectKey, grantedAt: now }
  file.prBots = { ...file.prBots, [botId]: record }
  return { created: !existing, authorization: { botId, ...record } }
}

export function revokePrBotProjectInFile(
  file: PersistedConfigFile,
  botId: string,
  projectKey?: string
): { revoked: boolean; projectKey: string | null } {
  const existing = file.prBots?.[botId]
  if (!existing) {
    return { revoked: false, projectKey: null }
  }
  if (projectKey && existing.projectKey !== projectKey) {
    throw new MemoryProviderPrBotConflictError(
      `PRBot "${botId}" is not authorized for the requested project`
    )
  }
  const next = { ...file.prBots }
  delete next[botId]
  file.prBots = next
  return { revoked: true, projectKey: existing.projectKey }
}
