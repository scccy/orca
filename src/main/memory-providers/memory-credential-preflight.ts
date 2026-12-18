import type { MemoryProviderService } from './memory-provider-service'
import type { RegisteredMemoryProviderEntry } from './memory-provider-registry'

export class MemoryCredentialStorageError extends Error {
  readonly code: string

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'MemoryCredentialStorageError'
    this.code = code
  }
}

export function toMemoryCredentialStorageError(
  error: unknown,
  context = '已拒绝调用远端记忆服务或修改本地配置'
): Error {
  if (error instanceof Error) {
    if (
      error.name === 'ZangaiMemoryKeychainError' ||
      /\[ZANGAI_KEYCHAIN_[A-Z_]+\]/.test(error.message) ||
      /[\u4e00-\u9fff]/.test(error.message)
    ) {
      return error
    }
    return new MemoryCredentialStorageError(
      'MEMORY_STORAGE_UNAVAILABLE',
      `[MEMORY_STORAGE_UNAVAILABLE] 无法安全保存记忆提供程序凭据（系统安全存储不可用），${context}。请确认系统钥匙串可用并授权后重试。原因：${error.message}`,
      { cause: error }
    )
  }
  return new MemoryCredentialStorageError(
    'MEMORY_STORAGE_UNAVAILABLE',
    `[MEMORY_STORAGE_UNAVAILABLE] 无法安全保存记忆提供程序凭据（系统安全存储不可用），${context}。原因：${String(error)}`
  )
}

export async function preflightCredentialStorageForProvisioning(input: {
  service: MemoryProviderService
  entry: RegisteredMemoryProviderEntry
}): Promise<void> {
  const { service, entry } = input
  try {
    await service.credentialStore.preflightWrite()
    if (entry.source !== 'plugin' || !entry.pluginKey) {
      return
    }
    const [
      { preflightCustomPluginSecretsWrite, pluginSecretsVaultPath, ZANGAI_UNAVAILABLE_ERROR },
      { getPluginsDataDir },
      { createZangaiMemorySecretStore }
    ] = await Promise.all([
      import('../plugins/storage/plugin-secrets-vault'),
      import('../plugins/discovery/plugin-discovery'),
      import('../host/zangai-memory-secret-store')
    ])
    const userDataPath = service.userDataPath
    const store = createZangaiMemorySecretStore({
      userDataPath,
      purpose: `plugin-secrets:${entry.pluginKey}`
    })
    if (!store) {
      throw new Error(ZANGAI_UNAVAILABLE_ERROR)
    }
    await preflightCustomPluginSecretsWrite({
      filePath: pluginSecretsVaultPath(getPluginsDataDir(userDataPath), entry.pluginKey),
      format: 'zangai-memory-keychain-v1',
      secretStore: store
    })
  } catch (error) {
    throw toMemoryCredentialStorageError(error)
  }
}
