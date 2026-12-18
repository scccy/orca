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
  DEFAULT_DELEGATE_OPERATIONS,
  type MemoryProviderDelegation,
  type MemoryProviderPrBotAuthorization,
  type PersistedConfigFile
} from './memory-provider-config-schema'
import {
  emptyPersistedConfigFile,
  isEnoent,
  parsePersistedConfigFile
} from './memory-provider-config-file'
import { MemoryProviderConfigMigrationOps } from './memory-provider-config-migrations'
import { MemoryProviderPrBotConfigOps } from './memory-provider-prbot-config-ops'
import type {
  MemoryProviderMigrationClaimResult,
  MemoryProviderMigrationPreviewWriteInput,
  MemoryProviderMigrationPreviewWriteResult,
  MemoryProviderMigrationRecord
} from './memory-provider-migration-records'
import {
  nextTakeover,
  normalizeTakeover,
  type MemoryProviderGlobalTakeover
} from './memory-provider-takeover'

export { MemoryProviderPrBotConflictError } from './memory-provider-prbot-authorizations'
export type { MemoryProviderPrBotAuthorization } from './memory-provider-config-schema'

export {
  MEMORY_PROVIDER_MIGRATION_STATUSES,
  memoryProviderMigrationKey,
  type MemoryProviderMigrationClaimRejection,
  type MemoryProviderMigrationClaimResult,
  type MemoryProviderMigrationPreviewWriteInput,
  type MemoryProviderMigrationPreviewWriteResult,
  type MemoryProviderMigrationRecord,
  type MemoryProviderMigrationStatus
} from './memory-provider-migration-records'

export function defaultMemoryProviderConfigPath(userDataPath: string): string {
  return join(userDataPath, 'memory-providers', 'config.json')
}

export class MemoryProviderConfigStore {
  private readonly migrationOps: MemoryProviderConfigMigrationOps
  private readonly prBotOps: MemoryProviderPrBotConfigOps
  private takeoverActiveCache: boolean | null = null

  constructor(readonly path: string) {
    this.migrationOps = new MemoryProviderConfigMigrationOps({
      readFile: () => this.readFile(),
      mutate: (fn) => this.mutate(fn)
    })
    this.prBotOps = new MemoryProviderPrBotConfigOps({
      readFile: () => this.readFile(),
      mutate: (fn) => this.mutate(fn)
    })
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

  async listPrBotAuthorizations(): Promise<MemoryProviderPrBotAuthorization[]> {
    return this.prBotOps.listPrBotAuthorizations()
  }

  async getPrBotAuthorization(botId: string): Promise<MemoryProviderPrBotAuthorization | null> {
    return this.prBotOps.getPrBotAuthorization(botId)
  }

  async grantPrBotProject(
    botId: string,
    projectKey: string
  ): Promise<{ created: boolean; authorization: MemoryProviderPrBotAuthorization }> {
    return this.prBotOps.grantPrBotProject(botId, projectKey)
  }

  async revokePrBotProject(
    botId: string,
    projectKey?: string
  ): Promise<{ revoked: boolean; projectKey: string | null }> {
    return this.prBotOps.revokePrBotProject(botId, projectKey)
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
    if (this.takeoverActiveCache !== null) {
      return this.takeoverActiveCache
    }
    let raw: string
    try {
      raw = readFileSync(this.path, 'utf8')
    } catch (error) {
      if (isEnoent(error)) {
        this.takeoverActiveCache = false
        return false
      }
      throw error
    }
    const parsed = parsePersistedConfigFile(raw)
    this.takeoverActiveCache = parsed.takeover?.active === true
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
    return next
  }

  async setTakeoverChecked(input: {
    active: boolean
    validate?: (file: PersistedConfigFile) => string | null
  }): Promise<{
    applied: boolean
    takeover: MemoryProviderGlobalTakeover
    error: string | null
  }> {
    let result: {
      applied: boolean
      takeover: MemoryProviderGlobalTakeover
      error: string | null
    } = {
      applied: false,
      takeover: normalizeTakeover(undefined),
      error: null
    }
    await this.mutate((file) => {
      if (input.active && input.validate) {
        const error = input.validate(file)
        if (error) {
          result = { applied: false, takeover: normalizeTakeover(file.takeover), error }
          return false
        }
      }
      const next = nextTakeover(input.active, Date.now())
      file.takeover = next
      result = { applied: true, takeover: next, error: null }
      return true
    })
    return result
  }

  async getConfigSnapshot(): Promise<PersistedConfigFile> {
    return this.readFile()
  }

  async getMigration(
    providerId: string,
    botId: string
  ): Promise<MemoryProviderMigrationRecord | null> {
    return this.migrationOps.getMigration(providerId, botId)
  }

  async listMigrations(providerId: string): Promise<Record<string, MemoryProviderMigrationRecord>> {
    return this.migrationOps.listMigrations(providerId)
  }

  async setMigration(
    providerId: string,
    botId: string,
    record: MemoryProviderMigrationRecord
  ): Promise<void> {
    await this.migrationOps.setMigration(providerId, botId, record)
  }

  async saveMigrationPreview(
    providerId: string,
    botId: string,
    input: MemoryProviderMigrationPreviewWriteInput
  ): Promise<MemoryProviderMigrationPreviewWriteResult> {
    return this.migrationOps.saveMigrationPreview(providerId, botId, input)
  }

  async claimMigration(
    providerId: string,
    botId: string,
    input: { previewTokenHash: string; claimToken: string; now: number }
  ): Promise<MemoryProviderMigrationClaimResult> {
    return this.migrationOps.claimMigration(providerId, botId, input)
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
    return this.migrationOps.completeMigration(providerId, botId, input)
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
    return this.migrationOps.failMigration(providerId, botId, input)
  }

  async cancelMigrationPreviews(providerId: string, botIds?: readonly string[]): Promise<string[]> {
    return this.migrationOps.cancelMigrationPreviews(providerId, botIds)
  }

  private async mutate(fn: (file: PersistedConfigFile) => boolean | void): Promise<boolean> {
    return inCredentialFileOrder(`${this.path}.mutation`, async () => {
      const file = await this.readFile()
      if (fn(file) === false) {
        return false
      }
      const dir = dirname(this.path)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      try {
        await chmod(dir, 0o700)
      } catch {}
      await stageCredentialFile(this.path, Buffer.from(JSON.stringify(file, null, 2), 'utf8'), {
        syncFile: true
      })
      try {
        await chmod(this.path, 0o600)
      } catch {}
      this.takeoverActiveCache = file.takeover?.active ?? false
      return true
    })
  }

  private async readFile(): Promise<PersistedConfigFile> {
    let raw: string
    try {
      raw = await readFile(this.path, 'utf8')
    } catch (error) {
      if (isEnoent(error)) {
        return emptyPersistedConfigFile()
      }
      throw error
    }
    return parsePersistedConfigFile(raw)
  }
}
