import type {
  MemoryProviderPrBotAuthorization,
  PersistedConfigFile
} from './memory-provider-config-schema'
import {
  getPrBotAuthorizationFromFile,
  grantPrBotProjectInFile,
  listPrBotAuthorizationsFromFile,
  revokePrBotProjectInFile
} from './memory-provider-prbot-authorizations'

type ConfigOps = {
  readFile: () => Promise<PersistedConfigFile>
  mutate: (fn: (file: PersistedConfigFile) => boolean | void) => Promise<boolean>
}

export class MemoryProviderPrBotConfigOps {
  constructor(private readonly ops: ConfigOps) {}

  async listPrBotAuthorizations(): Promise<MemoryProviderPrBotAuthorization[]> {
    return listPrBotAuthorizationsFromFile(await this.ops.readFile())
  }

  async getPrBotAuthorization(botId: string): Promise<MemoryProviderPrBotAuthorization | null> {
    return getPrBotAuthorizationFromFile(await this.ops.readFile(), botId)
  }

  async grantPrBotProject(
    botId: string,
    projectKey: string
  ): Promise<{ created: boolean; authorization: MemoryProviderPrBotAuthorization }> {
    let result: { created: boolean; authorization: MemoryProviderPrBotAuthorization } = {
      created: false,
      authorization: { botId, projectKey, grantedAt: 0 }
    }
    await this.ops.mutate((file) => {
      result = grantPrBotProjectInFile(file, botId, projectKey)
      return true
    })
    return result
  }

  async revokePrBotProject(
    botId: string,
    projectKey?: string
  ): Promise<{ revoked: boolean; projectKey: string | null }> {
    let result: { revoked: boolean; projectKey: string | null } = {
      revoked: false,
      projectKey: null
    }
    await this.ops.mutate((file) => {
      result = revokePrBotProjectInFile(file, botId, projectKey)
      return true
    })
    return result
  }
}
