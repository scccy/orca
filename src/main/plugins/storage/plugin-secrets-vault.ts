import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isQualifiedPluginKey } from '../../../shared/plugins/frames/plugin-tab-key'
import { PLUGIN_STORAGE_TOTAL_MAX_BYTES } from '../../../shared/plugins/workers/plugin-host-api-storage-schemas'
import type { SecretStore } from '../../../shared/secure-storage/secret-store'

export type PluginSecretsFormat = 'electron-safe-storage-v1' | 'zangai-memory-keychain-v1'

export type PersistedSecretsFile = {
  version: 1
  format: PluginSecretsFormat
  ciphertexts: Record<string, string>
}

export const ZANGAI_UNREADABLE_VAULT_ERROR =
  '[ZANGAI_KEYCHAIN_VAULT_UNREADABLE] 秘密凭据文件无法读取、格式不受支持或已损坏，已拒绝覆盖原有凭据。请检查文件权限或联系管理员。'
export const ZANGAI_UNAVAILABLE_ERROR =
  '[ZANGAI_KEYCHAIN_UNAVAILABLE] 葬爱版记忆钥匙串不可用，已拒绝保存凭据且未调用远端记忆服务。'

export function pluginSecretsVaultPath(pluginsDataDir: string, qualifiedKey: string): string {
  if (!isQualifiedPluginKey(qualifiedKey)) {
    throw new Error(`unsafe plugin key: ${qualifiedKey}`)
  }
  return join(pluginsDataDir, qualifiedKey, 'secrets.json.enc')
}

function isEnoent(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

function parseVault(raw: string, format: PluginSecretsFormat): PersistedSecretsFile | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null
  }
  if (!('version' in parsed) || parsed.version !== 1) {
    return null
  }
  if (!('format' in parsed) || parsed.format !== format) {
    return null
  }
  if (!('ciphertexts' in parsed)) {
    return null
  }
  const ciphertexts = parsed.ciphertexts
  if (typeof ciphertexts !== 'object' || ciphertexts === null || Array.isArray(ciphertexts)) {
    return null
  }
  const validated: Record<string, string> = {}
  for (const [key, value] of Object.entries(ciphertexts)) {
    if (typeof value !== 'string') {
      return null
    }
    validated[key] = value
  }
  return { version: 1, format, ciphertexts: validated }
}

export async function readCustomPluginSecretsVault(
  filePath: string,
  format: PluginSecretsFormat
): Promise<PersistedSecretsFile | null> {
  try {
    const metadata = await stat(filePath)
    if (metadata.size > PLUGIN_STORAGE_TOTAL_MAX_BYTES) {
      return null
    }
    return parseVault(await readFile(filePath, 'utf8'), format)
  } catch (error) {
    if (isEnoent(error)) {
      return { version: 1, format, ciphertexts: {} }
    }
    return null
  }
}

export async function requireCustomStore(
  store: SecretStore,
  mode: 'read' | 'write',
  hasExistingCiphertext = false
): Promise<SecretStore> {
  if (mode === 'read') {
    if (store.prepareForRead) {
      await store.prepareForRead()
    }
  } else if (store.prepareForWrite) {
    await store.prepareForWrite({ hasExistingCiphertext })
  }
  if (!store.isEncryptionAvailable('electron-sync')) {
    throw new Error(store.describeProtectionGap() ?? ZANGAI_UNAVAILABLE_ERROR)
  }
  if (store.describeSealing?.().kind === 'none') {
    throw new Error(store.describeProtectionGap() ?? ZANGAI_UNAVAILABLE_ERROR)
  }
  return store
}

export async function decryptCustomSecret(store: SecretStore, ciphertext: string): Promise<string> {
  const cipher = Buffer.from(ciphertext, 'base64')
  return store.decryptStringAsync
    ? store.decryptStringAsync(cipher, 'electron-sync')
    : store.decryptString(cipher)
}

export async function assertCustomVaultReadable(
  file: PersistedSecretsFile,
  store: SecretStore
): Promise<void> {
  for (const ciphertext of Object.values(file.ciphertexts)) {
    const value = await decryptCustomSecret(store, ciphertext)
    if (typeof value !== 'string') {
      throw new Error(ZANGAI_UNREADABLE_VAULT_ERROR)
    }
  }
}

export async function preflightCustomPluginSecretsWrite(input: {
  filePath: string
  format: PluginSecretsFormat
  secretStore: SecretStore
}): Promise<void> {
  const file = await readCustomPluginSecretsVault(input.filePath, input.format)
  if (!file) {
    throw new Error(ZANGAI_UNREADABLE_VAULT_ERROR)
  }
  const hasExistingCiphertext = Object.keys(file.ciphertexts).length > 0
  const store = await requireCustomStore(input.secretStore, 'write', hasExistingCiphertext)
  if (hasExistingCiphertext) {
    await assertCustomVaultReadable(file, store)
  }
}
