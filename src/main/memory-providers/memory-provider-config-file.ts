import {
  ConfigFileSchema,
  DEFAULT_DELEGATE_OPERATIONS,
  type PersistedConfigFile
} from './memory-provider-config-schema'

export function isEnoent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

export function emptyPersistedConfigFile(): PersistedConfigFile {
  return { version: 1, providers: {} }
}

export function parsePersistedConfigFile(raw: string): PersistedConfigFile {
  const parsed = ConfigFileSchema.safeParse(JSON.parse(raw))
  if (!parsed.success) {
    throw new Error('Invalid memory provider config file')
  }
  return {
    version: 1,
    providers: { ...parsed.data.providers },
    ...(parsed.data.prBots
      ? {
          prBots: Object.fromEntries(
            Object.entries(parsed.data.prBots).map(([key, record]) => [key, { ...record }])
          )
        }
      : {}),
    ...(parsed.data.takeover ? { takeover: { ...parsed.data.takeover } } : {}),
    ...(parsed.data.migrations
      ? {
          migrations: Object.fromEntries(
            Object.entries(parsed.data.migrations).map(([key, record]) => [key, { ...record }])
          )
        }
      : {}),
    ...(parsed.data.delegation
      ? {
          delegation: {
            delegateBotId: parsed.data.delegation.delegateBotId,
            allowedOperations: parsed.data.delegation.allowedOperations ?? [
              ...DEFAULT_DELEGATE_OPERATIONS
            ],
            ...(parsed.data.delegation.updatedAt !== undefined
              ? { updatedAt: parsed.data.delegation.updatedAt }
              : {})
          }
        }
      : {})
  }
}
