import { chmod, mkdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  getSecretStore,
  hasSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import {
  credentialFileExists,
  inCredentialFileOrder,
  stageCredentialFile
} from '../credentials/credential-file-io'

const SecretsVaultSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    entries: z.record(z.string().min(1), z.record(z.string().min(1), z.string()))
  })
)

type SecretsVault = {
  version: 1
  entries: Record<string, Record<string, string>>
}

const botEntryKey = (botId: string, providerId: string): string => `${botId}\u0000${providerId}`

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export function defaultMemoryAdminSecretsPath(userDataPath: string): string {
  return join(userDataPath, 'memory-providers', 'admin-secrets.enc')
}

export function defaultMemoryBotSecretsPath(userDataPath: string): string {
  return join(userDataPath, 'memory-providers', 'bot-secrets.enc')
}

/**
 * Encrypted at-rest vault for memory provider secrets (global admin secrets like `root_key` and
 * per-bot secrets like `bot_key`). Never falls back to plaintext storage and never exposes raw
 * secret values through listing/status methods.
 */
export class MemoryCredentialStore {
  private readonly adminPath: string
  private readonly botPath: string
  private readonly secretStore?: SecretStore

  constructor(
    paths: { adminPath: string; botPath: string } | string,
    options: { secretStore?: SecretStore } = {}
  ) {
    if (typeof paths === 'string') {
      this.adminPath = defaultMemoryAdminSecretsPath(paths)
      this.botPath = defaultMemoryBotSecretsPath(paths)
    } else {
      this.adminPath = paths.adminPath
      this.botPath = paths.botPath
    }
    this.secretStore = options.secretStore
  }

  /** Fail before any external call if credentials cannot be sealed or an existing key is unavailable. */
  async preflightWrite(): Promise<void> {
    const store = this.resolveStore()
    await this.readVault(this.adminPath)
    await this.readVault(this.botPath)
    if (store.prepareForWrite) {
      await store.prepareForWrite({
        hasExistingCiphertext:
          (await this.hasVaultCiphertext(this.adminPath)) ||
          (await this.hasVaultCiphertext(this.botPath))
      })
    }
    this.requireSealedStore(store)
  }

  async setAdminSecrets(
    providerId: string,
    secrets: Readonly<Record<string, string | null>>
  ): Promise<void> {
    await this.updateVault(this.adminPath, providerId, secrets)
  }

  async getAdminSecretConfigured(
    providerId: string,
    secretKeys: readonly string[]
  ): Promise<Record<string, boolean>> {
    const entries = await this.readEntryFlags(this.adminPath, providerId)
    return Object.fromEntries(secretKeys.map((key) => [key, entries.has(key)]))
  }

  /** Main-process internal read only; never forward this directly across RPC or into agent env. */
  async getAdminSecretsInternal(providerId: string): Promise<Record<string, string>> {
    return this.readEntry(this.adminPath, providerId)
  }

  async setBotSecrets(
    botId: string,
    providerId: string,
    secrets: Readonly<Record<string, string | null>>
  ): Promise<void> {
    await this.updateVault(this.botPath, botEntryKey(botId, providerId), secrets)
  }

  async getBotSecretConfigured(
    botId: string,
    providerId: string,
    secretKeys: readonly string[]
  ): Promise<Record<string, boolean>> {
    const entries = await this.readEntryFlags(this.botPath, botEntryKey(botId, providerId))
    return Object.fromEntries(secretKeys.map((key) => [key, entries.has(key)]))
  }

  /** Main-process internal read only; never forward this directly across RPC or into agent env. */
  async getBotSecretsInternal(botId: string, providerId: string): Promise<Record<string, string>> {
    return this.readEntry(this.botPath, botEntryKey(botId, providerId))
  }

  async deleteBotSecrets(botId: string): Promise<void> {
    await inCredentialFileOrder(`${this.botPath}.mutation`, async () => {
      const vault = await this.readVault(this.botPath)
      const prefix = `${botId}\u0000`
      let changed = false
      for (const key of Object.keys(vault.entries)) {
        if (key.startsWith(prefix)) {
          delete vault.entries[key]
          changed = true
        }
      }
      if (changed) {
        await this.writeVault(this.botPath, vault)
      }
    })
  }

  private async readEntryFlags(filePath: string, entryKey: string): Promise<Set<string>> {
    const entry = await this.readEntry(filePath, entryKey)
    return new Set(Object.keys(entry))
  }

  private async readEntry(filePath: string, entryKey: string): Promise<Record<string, string>> {
    return inCredentialFileOrder(`${filePath}.mutation`, async () => {
      const vault = await this.readVault(filePath)
      return { ...vault.entries[entryKey] }
    })
  }

  private async updateVault(
    filePath: string,
    entryKey: string,
    updates: Readonly<Record<string, string | null>>
  ): Promise<void> {
    await inCredentialFileOrder(`${filePath}.mutation`, async () => {
      const vault = await this.readVault(filePath)
      const current = { ...vault.entries[entryKey] }
      for (const [key, value] of Object.entries(updates)) {
        if (value === null || value === '') {
          delete current[key]
        } else {
          current[key] = value
        }
      }
      if (Object.keys(current).length === 0) {
        delete vault.entries[entryKey]
      } else {
        vault.entries[entryKey] = current
      }
      await this.writeVault(filePath, vault)
    })
  }

  private resolveStore(): SecretStore {
    const store = this.secretStore ?? (hasSecretStore() ? getSecretStore() : null)
    if (!store) {
      throw new Error(
        'OS-backed SecretStore is not initialized; refusing to store memory provider credentials'
      )
    }
    return store
  }

  private requireSealedStore(store: SecretStore = this.resolveStore()) {
    if (!store.isEncryptionAvailable('electron-sync')) {
      throw new Error(
        'OS-backed encryption is unavailable; refusing to store memory provider credentials in plaintext'
      )
    }
    if (store.describeSealing?.().kind === 'none') {
      throw new Error(
        'Secure credential sealing is unavailable; refusing to store memory provider credentials'
      )
    }
    return store
  }

  private async hasVaultCiphertext(filePath: string): Promise<boolean> {
    if (!(await credentialFileExists(filePath))) {
      return false
    }
    return (await readFile(filePath)).length > 0
  }

  private async readVault(filePath: string): Promise<SecretsVault> {
    if (!(await credentialFileExists(filePath))) {
      return { version: 1, entries: {} }
    }
    const raw = await readFile(filePath)
    if (raw.length === 0) {
      return { version: 1, entries: {} }
    }
    const resolved = this.resolveStore()
    if (resolved.prepareForRead) {
      await resolved.prepareForRead()
    }
    const store = this.requireSealedStore(resolved)
    const decrypted = store.decryptStringAsync
      ? await store.decryptStringAsync(raw, 'electron-sync')
      : store.decryptString(raw)
    const parsed = SecretsVaultSchema.safeParse(JSON.parse(decrypted))
    if (!parsed.success) {
      throw new Error('Could not parse decrypted memory provider credential vault')
    }
    return { version: 1, entries: { ...parsed.data.entries } }
  }

  private async writeVault(filePath: string, vault: SecretsVault): Promise<void> {
    if (Object.keys(vault.entries).length === 0) {
      try {
        await unlink(filePath)
      } catch (error) {
        if (!isEnoentError(error)) {
          throw error
        }
      }
      return
    }
    const store = this.resolveStore()
    if (store.prepareForWrite) {
      await store.prepareForWrite({
        hasExistingCiphertext: await this.hasVaultCiphertext(filePath)
      })
    }
    this.requireSealedStore(store)
    const plaintext = JSON.stringify(vault)
    const sealed = store.encryptStringAsync
      ? await store.encryptStringAsync(plaintext, 'electron-sync')
      : store.encryptString(plaintext)
    const dir = dirname(filePath)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    try {
      await chmod(dir, 0o700)
    } catch {}
    await stageCredentialFile(filePath, sealed, { syncFile: true })
    try {
      await chmod(filePath, 0o600)
    } catch {}
  }
}
