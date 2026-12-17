import { createHash } from 'node:crypto'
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

export async function computeTargetFingerprint(
  service: MemoryProviderService,
  entry: RegisteredMemoryProviderEntry,
  providerId: string,
  bot: Bot
): Promise<string> {
  const descriptor = entry.provider.descriptor
  const [enabled, adminConfig, adminSecretConfigured, botSecretConfigured] = await Promise.all([
    service.registry.isEnabled(providerId),
    service.configStore.getAdminConfig(providerId),
    service.credentialStore.getAdminSecretConfigured(
      providerId,
      descriptor.adminConfigSchema.filter((field) => field.secret).map((field) => field.key)
    ),
    service.credentialStore.getBotSecretConfigured(
      bot.id,
      providerId,
      descriptor.botConfigSchema.filter((field) => field.secret).map((field) => field.key)
    )
  ])
  return createHash('sha256')
    .update(
      stableJson({
        providerId,
        pluginId: descriptor.pluginId,
        version: descriptor.version,
        enabled,
        nativeMemoryMigration: descriptor.capabilities.nativeMemoryMigration === true,
        adminConfig,
        adminSecretConfigured,
        botId: bot.id,
        botFolder: bot.folder,
        botConfig: bot.externalMemory?.botConfig ?? {},
        botSecretConfigured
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
