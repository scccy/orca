import { chmod, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import {
  MemoryProviderConfigValueSchema,
  stripSecretConfigFields,
  type MemoryProviderConfigField,
  type MemoryProviderConfigValue
} from '../../shared/memory-providers/memory-provider-schemas'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { inCredentialFileOrder, stageCredentialFile } from '../credentials/credential-file-io'

const DEFAULT_DELEGATE_OPERATIONS = ['provisionBotKey', 'syncProjectKb', 'diagnose'] as const

const ProviderEntrySchema = lazyZodSchema(() =>
  z.object({
    enabled: z.boolean().optional(),
    adminConfig: z.record(z.string().min(1), MemoryProviderConfigValueSchema).optional()
  })
)

const DelegationSchema = lazyZodSchema(() =>
  z.object({
    delegateBotId: z.string().min(1).nullable(),
    allowedOperations: z.array(z.string().min(1)).optional(),
    updatedAt: z.number().optional()
  })
)

export const MEMORY_PROVIDER_MIGRATION_STATUSES = [
  'previewed',
  'completed',
  'failed',
  'cancelled'
] as const
export type MemoryProviderMigrationStatus = (typeof MEMORY_PROVIDER_MIGRATION_STATUSES)[number]

const MigrationSchema = lazyZodSchema(() =>
  z.object({
    status: z.enum(MEMORY_PROVIDER_MIGRATION_STATUSES),
    previewTokenHash: z.string().min(1).optional(),
    expiresAt: z.number().optional(),
    sourceDigest: z.string().min(1).optional(),
    targetFingerprint: z.string().min(1).optional(),
    filesImported: z.number().int().nonnegative().optional(),
    charsImported: z.number().int().nonnegative().optional(),
    recallVerified: z.boolean().optional(),
    message: z.string().optional(),
    confirmed: z.boolean().optional(),
    updatedAt: z.number()
  })
)

const ConfigFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    providers: z.record(z.string().min(1), ProviderEntrySchema).optional(),
    delegation: DelegationSchema.optional(),
    migrations: z.record(z.string().min(1), MigrationSchema).optional()
  })
)

export type MemoryProviderDelegation = {
  delegateBotId: string | null
  allowedOperations: string[]
  updatedAt?: number
}

export type MemoryProviderMigrationRecord = {
  status: MemoryProviderMigrationStatus
  previewTokenHash?: string
  expiresAt?: number
  sourceDigest?: string
  targetFingerprint?: string
  filesImported?: number
  charsImported?: number
  recallVerified?: boolean
  message?: string
  confirmed?: boolean
  updatedAt: number
}

type PersistedConfigFile = {
  version: 1
  providers: Record<
    string,
    { enabled?: boolean; adminConfig?: Record<string, MemoryProviderConfigValue> }
  >
  delegation?: MemoryProviderDelegation
  migrations?: Record<string, MemoryProviderMigrationRecord>
}

export function memoryProviderMigrationKey(providerId: string, botId: string): string {
  return `${providerId}\u0000${botId}`
}

export function defaultMemoryProviderConfigPath(userDataPath: string): string {
  return join(userDataPath, 'memory-providers', 'config.json')
}

export class MemoryProviderConfigStore {
  private readonly filePath: string

  constructor(filePath: string) {
    this.filePath = filePath
  }

  get path(): string {
    return this.filePath
  }

  async isEnabled(providerId: string): Promise<boolean> {
    const file = await this.readFile()
    return file.providers[providerId]?.enabled ?? true
  }

  async setEnabled(providerId: string, enabled: boolean): Promise<void> {
    await this.mutate((file) => {
      const current = file.providers[providerId] ?? {}
      file.providers[providerId] = { ...current, enabled }
    })
  }

  async getAdminConfig(providerId: string): Promise<Record<string, MemoryProviderConfigValue>> {
    const file = await this.readFile()
    return { ...file.providers[providerId]?.adminConfig }
  }

  async updateAdminConfig(
    providerId: string,
    updates: Readonly<Record<string, MemoryProviderConfigValue>>,
    schema: readonly Pick<MemoryProviderConfigField, 'key' | 'secret'>[] = []
  ): Promise<Record<string, MemoryProviderConfigValue>> {
    const safeUpdates = stripSecretConfigFields(updates, schema)
    let nextConfig: Record<string, MemoryProviderConfigValue> = {}
    await this.mutate((file) => {
      const current = file.providers[providerId] ?? {}
      const merged = stripSecretConfigFields({ ...current.adminConfig, ...safeUpdates }, schema)
      file.providers[providerId] = { ...current, adminConfig: merged }
      nextConfig = merged
    })
    return nextConfig
  }

  async getDelegation(): Promise<MemoryProviderDelegation> {
    const file = await this.readFile()
    return {
      delegateBotId: file.delegation?.delegateBotId ?? null,
      allowedOperations: file.delegation?.allowedOperations ?? [...DEFAULT_DELEGATE_OPERATIONS],
      ...(file.delegation?.updatedAt !== undefined ? { updatedAt: file.delegation.updatedAt } : {})
    }
  }

  async setDelegation(input: {
    delegateBotId: string | null
    allowedOperations?: readonly string[]
  }): Promise<MemoryProviderDelegation> {
    const next: MemoryProviderDelegation = {
      delegateBotId: input.delegateBotId,
      allowedOperations: input.allowedOperations
        ? [...new Set(input.allowedOperations)]
        : [...DEFAULT_DELEGATE_OPERATIONS],
      updatedAt: Date.now()
    }
    await this.mutate((file) => {
      file.delegation = next
    })
    return next
  }

  async isDelegationAuthorized(
    botId: string | null | undefined,
    operation: string
  ): Promise<boolean> {
    if (!botId) {
      return false
    }
    const delegation = await this.getDelegation()
    return delegation.delegateBotId === botId && delegation.allowedOperations.includes(operation)
  }

  async getMigration(
    providerId: string,
    botId: string
  ): Promise<MemoryProviderMigrationRecord | null> {
    const file = await this.readFile()
    return file.migrations?.[memoryProviderMigrationKey(providerId, botId)] ?? null
  }

  async listMigrations(providerId: string): Promise<Record<string, MemoryProviderMigrationRecord>> {
    const file = await this.readFile()
    const prefix = `${providerId}\u0000`
    const matching: Record<string, MemoryProviderMigrationRecord> = {}
    for (const [key, record] of Object.entries(file.migrations ?? {})) {
      if (key.startsWith(prefix)) {
        matching[key.slice(prefix.length)] = record
      }
    }
    return matching
  }

  async setMigration(
    providerId: string,
    botId: string,
    record: MemoryProviderMigrationRecord
  ): Promise<void> {
    await this.mutate((file) => {
      file.migrations = {
        ...file.migrations,
        [memoryProviderMigrationKey(providerId, botId)]: record
      }
    })
  }

  async cancelMigrationPreviews(providerId: string, botIds?: readonly string[]): Promise<string[]> {
    const cancelled: string[] = []
    const filter = botIds ? new Set(botIds) : null
    await this.mutate((file) => {
      const migrations = { ...file.migrations }
      const prefix = `${providerId}\u0000`
      for (const [key, record] of Object.entries(migrations)) {
        if (
          !key.startsWith(prefix) ||
          (record.status !== 'previewed' && record.status !== 'failed')
        ) {
          continue
        }
        const botId = key.slice(prefix.length)
        if (filter && !filter.has(botId)) {
          continue
        }
        migrations[key] = { status: 'cancelled', updatedAt: Date.now() }
        cancelled.push(botId)
      }
      file.migrations = migrations
    })
    return cancelled
  }

  private async mutate(fn: (file: PersistedConfigFile) => void): Promise<void> {
    await inCredentialFileOrder(`${this.filePath}.mutation`, async () => {
      const file = await this.readFile()
      fn(file)
      const dir = dirname(this.filePath)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      try {
        await chmod(dir, 0o700)
      } catch {}
      await stageCredentialFile(this.filePath, Buffer.from(JSON.stringify(file, null, 2), 'utf8'), {
        syncFile: true
      })
      try {
        await chmod(this.filePath, 0o600)
      } catch {}
    })
  }

  private async readFile(): Promise<PersistedConfigFile> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const parsed = ConfigFileSchema.safeParse(JSON.parse(raw))
      if (!parsed.success) {
        return { version: 1, providers: {} }
      }
      return {
        version: 1,
        providers: { ...parsed.data.providers },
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
    } catch {
      return { version: 1, providers: {} }
    }
  }
}
