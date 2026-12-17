import { readFileSync } from 'node:fs'
import { chmod, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  stripSecretConfigFields,
  type MemoryProviderConfigField,
  type MemoryProviderConfigValue
} from '../../shared/memory-providers/memory-provider-schemas'
import { inCredentialFileOrder, stageCredentialFile } from '../credentials/credential-file-io'
import {
  ConfigFileSchema,
  DEFAULT_DELEGATE_OPERATIONS,
  type MemoryProviderDelegation,
  type PersistedConfigFile
} from './memory-provider-config-schema'
import {
  cancelMigrationRecords,
  claimMigrationRecord,
  completeMigrationRecord,
  failMigrationRecord,
  memoryProviderMigrationKey,
  type MemoryProviderMigrationClaimResult,
  type MemoryProviderMigrationRecord
} from './memory-provider-migration-records'
import {
  MemoryProviderTakeoverSchema,
  nextTakeover,
  normalizeTakeover,
  type MemoryProviderGlobalTakeover
} from './memory-provider-takeover'

export {
  MEMORY_PROVIDER_MIGRATION_STATUSES,
  memoryProviderMigrationKey,
  type MemoryProviderMigrationClaimRejection,
  type MemoryProviderMigrationClaimResult,
  type MemoryProviderMigrationRecord,
  type MemoryProviderMigrationStatus
} from './memory-provider-migration-records'

export function defaultMemoryProviderConfigPath(userDataPath: string): string {
  return join(userDataPath, 'memory-providers', 'config.json')
}

export class MemoryProviderConfigStore {
  private readonly filePath: string
  private takeoverActiveCache: boolean | null = null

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

  isTakeoverActiveSync(): boolean {
    if (this.takeoverActiveCache === null) {
      try {
        const parsed = MemoryProviderTakeoverSchema.safeParse(
          JSON.parse(readFileSync(this.filePath, 'utf8')).takeover
        )
        this.takeoverActiveCache = parsed.success && parsed.data.active
      } catch {
        this.takeoverActiveCache = false
      }
    }
    return this.takeoverActiveCache
  }

  async getTakeover(): Promise<MemoryProviderGlobalTakeover> {
    return normalizeTakeover((await this.readFile()).takeover)
  }

  async setTakeover(input: { active: boolean }): Promise<MemoryProviderGlobalTakeover> {
    const next = nextTakeover(input.active, Date.now())
    await this.mutate((file) => {
      file.takeover = next
    })
    this.takeoverActiveCache = next.active
    return next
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

  async claimMigration(
    providerId: string,
    botId: string,
    input: { previewTokenHash: string; claimToken: string; now: number }
  ): Promise<MemoryProviderMigrationClaimResult> {
    let result: MemoryProviderMigrationClaimResult = { status: 'rejected', reason: 'not_previewed' }
    await this.mutate((file) => {
      const next = claimMigrationRecord(file.migrations, providerId, botId, input)
      result = next.result
      if (next.migrations) {
        file.migrations = next.migrations
      }
    })
    return result
  }

  async completeMigration(
    providerId: string,
    botId: string,
    input: {
      claimToken: string
      filesImported: number
      charsImported: number
      now: number
    }
  ): Promise<boolean> {
    let completed = false
    await this.mutate((file) => {
      const next = completeMigrationRecord(file.migrations, providerId, botId, input)
      completed = next.completed
      if (next.migrations) {
        file.migrations = next.migrations
      }
    })
    return completed
  }

  async failMigration(
    providerId: string,
    botId: string,
    input: {
      claimToken: string
      message: string
      recallVerified?: boolean
      now: number
    }
  ): Promise<boolean> {
    let failed = false
    await this.mutate((file) => {
      const next = failMigrationRecord(file.migrations, providerId, botId, input)
      failed = next.failed
      if (next.migrations) {
        file.migrations = next.migrations
      }
    })
    return failed
  }

  async cancelMigrationPreviews(providerId: string, botIds?: readonly string[]): Promise<string[]> {
    let cancelled: string[] = []
    await this.mutate((file) => {
      const next = cancelMigrationRecords(file.migrations, providerId, botIds, Date.now())
      cancelled = next.cancelled
      file.migrations = next.migrations
    })
    return cancelled
  }

  private async mutate(fn: (file: PersistedConfigFile) => void): Promise<void> {
    await inCredentialFileOrder(`${this.filePath}.mutation`, async () => {
      const file = await this.readFile()
      fn(file)
      this.takeoverActiveCache = file.takeover?.active ?? false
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
      this.takeoverActiveCache = parsed.data.takeover?.active === true
      return {
        version: 1,
        providers: { ...parsed.data.providers },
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
    } catch {
      this.takeoverActiveCache = false
      return { version: 1, providers: {} }
    }
  }
}
