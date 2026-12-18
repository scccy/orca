import {
  stripSecretConfigFields,
  type MemoryProviderConfigField,
  type MemoryProviderConfigValue
} from '../../shared/memory-providers/memory-provider-schemas'
import type { PersistedConfigFile } from './memory-provider-config-schema'

export function restoreMemoryProviderAdminConfig(
  file: PersistedConfigFile,
  providerId: string,
  previousConfig: Readonly<Record<string, MemoryProviderConfigValue>>,
  schema: readonly Pick<MemoryProviderConfigField, 'key' | 'secret'>[]
): void {
  const safePrevious = stripSecretConfigFields(previousConfig, schema)
  const current = file.providers[providerId] ?? {}
  if (Object.keys(safePrevious).length === 0) {
    delete current.adminConfig
    if (Object.keys(current).length === 0) {
      delete file.providers[providerId]
    } else {
      file.providers[providerId] = current
    }
    return
  }
  file.providers[providerId] = { ...current, adminConfig: safePrevious }
}
