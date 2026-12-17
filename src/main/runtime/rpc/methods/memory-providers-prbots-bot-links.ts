import type { Bot } from '../../../../shared/bot-types'
import type { MemoryProviderPrBotAuthorization } from '../../../memory-providers/memory-provider-config-store'
import { botHomeFolder } from '../../../bots/bot-home'
import { advanceBotToolsEpoch } from '../../../bots/bot-tools-revision'
import { InvalidArgumentError, type RpcContext } from '../core'
import {
  matchesTargetBinding,
  type TargetBotBindingSnapshot
} from './memory-providers-prbots-access'

export async function updateBotLinkedProjectKeys(
  context: RpcContext,
  bot: Bot,
  providerId: string,
  projectKey: string,
  linked: boolean,
  expectedBinding?: TargetBotBindingSnapshot
): Promise<void> {
  let stale = false
  let wrote = false
  await context.runtime.bots.update(bot.id, (current) => {
    if (expectedBinding && !matchesTargetBinding(current, expectedBinding)) {
      stale = true
      return null
    }
    if (!linked && !current.externalMemory) {
      return null
    }
    const currentKeys = new Set(current.externalMemory?.linkedProjectKeys ?? [])
    if (linked) {
      currentKeys.add(projectKey)
    } else {
      currentKeys.delete(projectKey)
    }
    wrote = true
    return {
      externalMemory: {
        on: current.externalMemory?.on ?? false,
        providerId: current.externalMemory?.providerId ?? providerId,
        ...(current.externalMemory?.autoInjectMode
          ? { autoInjectMode: current.externalMemory.autoInjectMode }
          : {}),
        ...(current.externalMemory?.botConfig
          ? { botConfig: current.externalMemory.botConfig }
          : {}),
        linkedProjectKeys: [...currentKeys]
      }
    }
  })
  if (stale) {
    throw new InvalidArgumentError(
      `Bot "${bot.id}" memory configuration or project changed during the operation`
    )
  }
  if (!wrote) {
    return
  }
  advanceBotToolsEpoch(botHomeFolder(bot))
  await context.runtime.memoryProviders.revokeWorkerMemoryBot(bot.id, 'bot_project_kb_changed')
}

export function toPrBotProject(
  authorization: MemoryProviderPrBotAuthorization,
  bot: Bot | undefined
): MemoryProviderPrBotAuthorization & { botName?: string } {
  return { ...authorization, ...(bot ? { botName: bot.name } : {}) }
}
