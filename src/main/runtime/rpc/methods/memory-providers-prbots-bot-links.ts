import type { Bot } from '../../../../shared/bot-types'
import type { MemoryProviderPrBotAuthorization } from '../../../memory-providers/memory-provider-config-store'
import { botHomeFolder } from '../../../bots/bot-home'
import { advanceBotToolsEpoch } from '../../../bots/bot-tools-revision'
import type { RpcContext } from '../core'

export async function updateBotLinkedProjectKeys(
  context: RpcContext,
  bot: Bot,
  providerId: string,
  projectKey: string,
  linked: boolean
): Promise<void> {
  const currentKeys = new Set(bot.externalMemory?.linkedProjectKeys ?? [])
  if (linked) {
    currentKeys.add(projectKey)
  } else {
    currentKeys.delete(projectKey)
  }
  const nextKeys = [...currentKeys]
  if (!linked && !bot.externalMemory) {
    return
  }
  await context.runtime.bots.update(bot.id, (current) => ({
    externalMemory: {
      on: current.externalMemory?.on ?? false,
      providerId: current.externalMemory?.providerId ?? providerId,
      ...(current.externalMemory?.autoInjectMode
        ? { autoInjectMode: current.externalMemory.autoInjectMode }
        : {}),
      ...(current.externalMemory?.botConfig ? { botConfig: current.externalMemory.botConfig } : {}),
      ...(nextKeys.length > 0 ? { linkedProjectKeys: nextKeys } : { linkedProjectKeys: [] })
    }
  }))
  advanceBotToolsEpoch(botHomeFolder(bot))
  await context.runtime.memoryProviders.revokeWorkerMemoryBot(bot.id, 'bot_project_kb_changed')
}

export function toPrBotProject(
  authorization: MemoryProviderPrBotAuthorization,
  bot: Bot | undefined
): MemoryProviderPrBotAuthorization & { botName?: string } {
  return { ...authorization, ...(bot ? { botName: bot.name } : {}) }
}
