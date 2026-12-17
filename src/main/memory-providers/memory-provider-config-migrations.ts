import type { PersistedConfigFile } from './memory-provider-config-schema'
import {
  applyMigrationPreviewRecord,
  cancelMigrationRecords,
  claimMigrationRecord,
  completeMigrationRecord,
  failMigrationRecord,
  memoryProviderMigrationKey,
  type MemoryProviderMigrationClaimResult,
  type MemoryProviderMigrationPreviewWriteInput,
  type MemoryProviderMigrationPreviewWriteResult,
  type MemoryProviderMigrationRecord
} from './memory-provider-migration-records'

export type MemoryProviderConfigStoreAccess = {
  readFile: () => Promise<PersistedConfigFile>
  mutate: (fn: (file: PersistedConfigFile) => boolean | void) => Promise<boolean>
}

export class MemoryProviderConfigMigrationOps {
  constructor(private readonly access: MemoryProviderConfigStoreAccess) {}

  async getMigration(
    providerId: string,
    botId: string
  ): Promise<MemoryProviderMigrationRecord | null> {
    const file = await this.access.readFile()
    return file.migrations?.[memoryProviderMigrationKey(providerId, botId)] ?? null
  }

  async listMigrations(providerId: string): Promise<Record<string, MemoryProviderMigrationRecord>> {
    const file = await this.access.readFile()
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
    await this.access.mutate((file) => {
      file.migrations = {
        ...file.migrations,
        [memoryProviderMigrationKey(providerId, botId)]: record
      }
    })
  }

  async saveMigrationPreview(
    providerId: string,
    botId: string,
    input: MemoryProviderMigrationPreviewWriteInput
  ): Promise<MemoryProviderMigrationPreviewWriteResult> {
    let result: MemoryProviderMigrationPreviewWriteResult = { status: 'blocked', record: null }
    await this.access.mutate((file) => {
      const next = applyMigrationPreviewRecord(
        file.migrations,
        providerId,
        botId,
        input,
        Date.now()
      )
      result = next.result
      if (!next.migrations) {
        return false
      }
      file.migrations = next.migrations
      return true
    })
    return result
  }

  async claimMigration(
    providerId: string,
    botId: string,
    input: { previewTokenHash: string; claimToken: string; now: number }
  ): Promise<MemoryProviderMigrationClaimResult> {
    let result: MemoryProviderMigrationClaimResult = { status: 'rejected', reason: 'not_previewed' }
    await this.access.mutate((file) => {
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
    await this.access.mutate((file) => {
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
    await this.access.mutate((file) => {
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
    await this.access.mutate((file) => {
      const next = cancelMigrationRecords(file.migrations, providerId, botIds, Date.now())
      cancelled = next.cancelled
      file.migrations = next.migrations
    })
    return cancelled
  }
}
