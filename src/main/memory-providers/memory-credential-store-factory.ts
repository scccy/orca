import { createZangaiMemorySecretStore } from '../host/zangai-memory-secret-store'
import {
  defaultMemoryAdminSecretsPath,
  defaultMemoryBotSecretsPath,
  MemoryCredentialStore
} from './memory-credential-store'

export function createMemoryCredentialStore(userDataPath: string): MemoryCredentialStore {
  const zangaiSecretStore = createZangaiMemorySecretStore({
    userDataPath,
    purpose: 'memory-credentials'
  })
  return new MemoryCredentialStore(
    {
      adminPath: defaultMemoryAdminSecretsPath(userDataPath),
      botPath: defaultMemoryBotSecretsPath(userDataPath)
    },
    zangaiSecretStore ? { secretStore: zangaiSecretStore } : {}
  )
}
