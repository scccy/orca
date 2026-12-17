import { createHash } from 'node:crypto'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { classifyMemoryProviderStatus } from '../../../../shared/memory-providers/memory-provider-diagnostics'
import type { Bot } from '../../../../shared/bot-types'
import type { MemoryProviderMigrationAuthorization } from '../../../../shared/memory-providers/memory-provider-interface'
import type {
  MemoryProviderMigrationFailureKind,
  MemoryProviderMigrationRecallVerification
} from '../../../../shared/memory-providers/memory-provider-rpc-types'
import type { NativeMemorySource } from '../../../memory-providers/memory-migration-source'
import type { RegisteredMemoryProviderEntry } from '../../../memory-providers/memory-provider-registry'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'

export const PREVIEW_TTL_MS = 15 * 60_000
export const MIGRATION_WRITE_TIMEOUT_MS = 30_000

export function previewTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object'
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

export function isBotAuthorizedForProvider(bot: Bot, providerId: string): boolean {
  return bot.externalMemory?.on === true && bot.externalMemory?.providerId === providerId
}

export function hasUsableSessionMcpConfig(config: unknown): boolean {
  if (!isRecord(config)) {
    return false
  }
  if (config.transport === 'http') {
    return typeof config.url === 'string' && config.url.length > 0
  }
  if (config.transport === 'stdio') {
    return typeof config.command === 'string' && config.command.length > 0
  }
  return false
}

export async function hasActiveSessionMcpPath(
  service: MemoryProviderService,
  entry: RegisteredMemoryProviderEntry,
  providerId: string,
  bot: Bot
): Promise<boolean> {
  if (typeof entry.provider.getSessionMcpConfig !== 'function') {
    return false
  }
  try {
    const scope = await service.resolveBotScope({ botId: bot.id })
    const auth = await service.registry.resolveAuthFor(providerId, bot.id)
    const config = await withTimeout(
      Promise.resolve(
        entry.provider.getSessionMcpConfig(scope.ctx, {
          ...auth,
          botConfig: bot.externalMemory?.botConfig ?? {}
        })
      ).catch(() => null),
      entry.recallTimeoutMs,
      null
    )
    return hasUsableSessionMcpConfig(config)
  } catch {
    return false
  }
}

export async function computeTargetFingerprint(
  service: MemoryProviderService,
  entry: RegisteredMemoryProviderEntry,
  providerId: string,
  bot: Bot
): Promise<string> {
  const descriptor = entry.provider.descriptor
  const [enabled, adminConfig, adminSecrets, botSecrets] = await Promise.all([
    service.registry.isEnabled(providerId),
    service.configStore.getAdminConfig(providerId),
    service.credentialStore.getAdminSecretsInternal(providerId),
    service.credentialStore.getBotSecretsInternal(bot.id, providerId)
  ])
  const adminSecretFingerprint = createHash('sha256').update(stableJson(adminSecrets)).digest('hex')
  const botSecretFingerprint = createHash('sha256').update(stableJson(botSecrets)).digest('hex')
  return createHash('sha256')
    .update(
      stableJson({
        providerId,
        pluginId: descriptor.pluginId,
        version: descriptor.version,
        enabled,
        nativeMemoryMigration: descriptor.capabilities.nativeMemoryMigration === true,
        adminConfig,
        adminSecretFingerprint,
        botId: bot.id,
        botFolder: bot.folder,
        botConfig: bot.externalMemory?.botConfig ?? {},
        botSecretFingerprint
      })
    )
    .digest('hex')
}

export function classifyMigrationError(message: string): MemoryProviderMigrationFailureKind {
  const classification = classifyMemoryProviderStatus({
    status: { ok: false, state: 'error', message },
    capabilitiesDeclared: true
  })
  if (classification === 'unreachable') {
    return 'unreachable'
  }
  if (classification === 'invalid_credentials') {
    return 'invalid_credentials'
  }
  if (classification === 'missing_capability') {
    return 'missing_capability'
  }
  return 'provider_error'
}

export function migrationCapable(entry: RegisteredMemoryProviderEntry): boolean {
  return entry.provider.descriptor.capabilities.nativeMemoryMigration === true
}

export function sourceSummary(source: NativeMemorySource) {
  return {
    files: source.files.map(({ path, bytes, chars, sha256 }) => ({ path, bytes, chars, sha256 })),
    totalFiles: source.totalFiles,
    totalChars: source.totalChars,
    totalBytes: source.totalBytes,
    digest: source.digest
  }
}

export function buildMigrationAuthorization(input: {
  providerId: string
  botId: string
  sourceDigest: string
}): MemoryProviderMigrationAuthorization {
  return {
    granted: true,
    operation: 'migrateBotMemory',
    caller: 'host-owner',
    providerId: input.providerId,
    botId: input.botId,
    sourceDigest: input.sourceDigest
  }
}

export function emptyMigrationSource() {
  return {
    files: [],
    totalFiles: 0,
    totalChars: 0,
    totalBytes: 0,
    digest: createHash('sha256').update('').digest('hex')
  }
}

export function migrationVerification(
  verified: boolean,
  matchedCount: number
): MemoryProviderMigrationRecallVerification {
  return {
    verified,
    matchedCount
  }
}
