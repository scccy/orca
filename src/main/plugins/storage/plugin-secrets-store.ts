import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { guardedSafeStorage as safeStorage } from '../../host/safe-storage-availability'
import {
  assessSecretProtection,
  type SecretProtectionAssessment
} from '../../host/electron-secret-store'
import { isUnreadableError, writeSecureFile } from '../../../shared/secure-storage/secure-file'
import type { SecretStore } from '../../../shared/secure-storage/secret-store'
import {
  PLUGIN_STORAGE_KEY_LIMIT,
  PLUGIN_STORAGE_TOTAL_MAX_BYTES
} from '../../../shared/plugins/workers/plugin-host-api-storage-schemas'
import { pluginDataDir } from './plugin-storage-store'
import {
  assertCustomVaultReadable,
  decryptCustomSecret,
  preflightCustomPluginSecretsWrite,
  requireCustomStore,
  ZANGAI_UNREADABLE_VAULT_ERROR,
  ZANGAI_UNAVAILABLE_ERROR,
  type PersistedSecretsFile,
  type PluginSecretsFormat
} from './plugin-secrets-vault'

export type { PluginSecretsFormat } from './plugin-secrets-vault'

// SafeStorage vault writes fail without OS encryption; never fall back to plaintext.

export type PluginSecretsResult<T> = { ok: true; value: T } | { ok: false; error: string }

const UNREADABLE_VAULT_ERROR = 'secret vault exists but could not be read; refusing to overwrite it'

/** At-rest protection plugin secrets get; backs the `secrets.protection` host method. */
export function pluginSecretsProtection(): SecretProtectionAssessment {
  return assessSecretProtection()
}

export class PluginSecretsStore {
  private readonly filePath: string
  private readonly customStore?: SecretStore
  private readonly format: PluginSecretsFormat

  constructor(
    pluginsDataDir: string,
    qualifiedKey: string,
    options: { secretStore?: SecretStore; format?: PluginSecretsFormat } = {}
  ) {
    this.filePath = join(pluginDataDir(pluginsDataDir, qualifiedKey), 'secrets.json.enc')
    this.customStore = options.secretStore
    this.format =
      options.format ??
      (options.secretStore ? 'zangai-memory-keychain-v1' : 'electron-safe-storage-v1')
  }

  /** Null means unreadable, never empty. */
  private read(): PersistedSecretsFile | null {
    const empty: PersistedSecretsFile = {
      version: 1,
      format: this.format,
      ciphertexts: {}
    }
    try {
      if (!existsSync(this.filePath)) {
        return empty
      }
      if (statSync(this.filePath).size > PLUGIN_STORAGE_TOTAL_MAX_BYTES) {
        return this.customStore ? null : empty
      }
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as PersistedSecretsFile
      if (
        parsed &&
        parsed.version === 1 &&
        parsed.format === this.format &&
        parsed.ciphertexts &&
        typeof parsed.ciphertexts === 'object' &&
        !Array.isArray(parsed.ciphertexts)
      ) {
        return parsed
      }
      if (this.customStore) {
        return null
      }
    } catch (error) {
      // Read denial cannot prove emptiness; replacing the vault would silently drop every other secret.
      if (isUnreadableError(error)) {
        return null
      }
      if (this.customStore) {
        return null
      }
      // Corrupt default vaults read as empty; set() rewrites a valid file.
    }
    return empty
  }

  private unreadableError(): string {
    return this.customStore ? ZANGAI_UNREADABLE_VAULT_ERROR : UNREADABLE_VAULT_ERROR
  }

  async preflightWrite(): Promise<void> {
    if (this.customStore) {
      await preflightCustomPluginSecretsWrite({
        filePath: this.filePath,
        format: this.format,
        secretStore: this.customStore
      })
      return
    }
    const file = this.read()
    if (!file) {
      throw new Error(this.unreadableError())
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('OS-backed encryption is unavailable; secret not stored')
    }
    if (pluginSecretsProtection().level === 'obfuscated') {
      throw new Error(
        'OS keyring is unavailable (Linux basic_text backend); secret not stored. Install and unlock gnome-keyring or kwallet, then restart Orca.'
      )
    }
  }

  async get(key: string): Promise<PluginSecretsResult<string | null>> {
    const file = this.read()
    if (!file) {
      return { ok: false, error: this.unreadableError() }
    }
    const ciphertext = file.ciphertexts[key]
    if (typeof ciphertext !== 'string') {
      return { ok: true, value: null }
    }
    if (this.customStore) {
      try {
        const store = await requireCustomStore(this.customStore, 'read')
        return { ok: true, value: await decryptCustomSecret(store, ciphertext) }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : this.unreadableError()
        }
      }
    }
    if (!safeStorage.isEncryptionAvailable()) {
      return { ok: false, error: 'OS-backed encryption is unavailable' }
    }
    try {
      return { ok: true, value: safeStorage.decryptString(Buffer.from(ciphertext, 'base64')) }
    } catch {
      return { ok: false, error: 'failed to decrypt stored secret' }
    }
  }

  async set(key: string, value: string): Promise<PluginSecretsResult<true>> {
    const file = this.read()
    if (!file) {
      return { ok: false, error: this.unreadableError() }
    }
    if (
      !Object.hasOwn(file.ciphertexts, key) &&
      Object.keys(file.ciphertexts).length >= PLUGIN_STORAGE_KEY_LIMIT
    ) {
      return { ok: false, error: `secret vault exceeds the ${PLUGIN_STORAGE_KEY_LIMIT}-key limit` }
    }
    const hasExistingCiphertext = Object.keys(file.ciphertexts).length > 0
    let sealed: string
    if (this.customStore) {
      try {
        const store = await requireCustomStore(this.customStore, 'write', hasExistingCiphertext)
        if (hasExistingCiphertext) {
          await assertCustomVaultReadable(file, store)
        }
        sealed = (
          store.encryptStringAsync
            ? await store.encryptStringAsync(value, 'electron-sync')
            : store.encryptString(value)
        ).toString('base64')
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : ZANGAI_UNAVAILABLE_ERROR
        }
      }
    } else {
      if (!safeStorage.isEncryptionAvailable()) {
        return { ok: false, error: 'OS-backed encryption is unavailable; secret not stored' }
      }
      // Why: Linux basic_text seals with a built-in key, which is plaintext to anyone reading the file.
      if (pluginSecretsProtection().level === 'obfuscated') {
        return {
          ok: false,
          error:
            'OS keyring is unavailable (Linux basic_text backend); secret not stored. Install and unlock gnome-keyring or kwallet, then restart Orca.'
        }
      }
      sealed = safeStorage.encryptString(value).toString('base64')
    }
    file.ciphertexts[key] = sealed
    const nextFile = JSON.stringify(file, null, 2)
    if (Buffer.byteLength(nextFile, 'utf8') > PLUGIN_STORAGE_TOTAL_MAX_BYTES) {
      return { ok: false, error: `secret vault exceeds ${PLUGIN_STORAGE_TOTAL_MAX_BYTES} bytes` }
    }
    writeSecureFile(this.filePath, nextFile)
    return { ok: true, value: true }
  }

  async delete(key: string): Promise<void> {
    const file = this.read()
    if (!file) {
      // Rewriting what we could not read would drop every other secret in the vault.
      return
    }
    if (Object.hasOwn(file.ciphertexts, key)) {
      delete file.ciphertexts[key]
      writeSecureFile(this.filePath, JSON.stringify(file, null, 2))
    }
  }
}
