import type { Bot } from '../../shared/bot-types'
import type { BotController } from './bot-controller'
import type { BotLookAroundStore } from './bot-look-around-store'
import { hostSalvageStore } from './bot-memory-salvage-store'
import {
  diffProjectBoundBotMcpScopes,
  snapshotProjectBoundBotMcpScopes,
  type ProjectBoundBotMcpScopesSnapshot
} from './bot-project-session-context'
import type { BotProjectRuntimeEnvStore } from './bot-project-runtime-env'
import type { BotSharePicksStore } from './sharing/bot-share-picks-store'
import type { UnsettledBotSessions } from './bot-unsettled-sessions'

export async function forgetRuntimeBotResources(deps: {
  botId: string
  botSharePicks: () => Promise<BotSharePicksStore>
  lookAround: Pick<BotLookAroundStore, 'forget'>
  unsettledBotSessions: Pick<UnsettledBotSessions, 'forget'>
  botWork: { forgetBot: (botId: string) => Promise<void> }
  botItems: { forgetBot: (botId: string) => Promise<void> }
  bots: Pick<BotController, 'memory' | 'slackIcons'>
  forgetSharedBot: (botId: string) => Promise<void>
  forgetTelegram: (botId: string) => Promise<void> | undefined
  forgetLark: (botId: string) => Promise<unknown> | undefined
  forgetMemoryProviders: (botId: string) => Promise<void> | undefined
}): Promise<void> {
  const { botId } = deps
  void deps
    .botSharePicks()
    .then((picks) => picks.forget(botId))
    .catch(() => undefined)
  deps.lookAround.forget(botId)
  deps.unsettledBotSessions.forget(botId)
  void deps.botWork.forgetBot(botId)
  await deps.botItems.forgetBot(botId)
  deps.bots.memory.removed(botId)
  void hostSalvageStore()
    .forget(botId)
    .catch(() => undefined)
  await deps.forgetSharedBot(botId)
  void deps.forgetTelegram(botId)?.catch(() => undefined)
  void deps.forgetLark(botId)?.catch(() => undefined)
  void deps.forgetMemoryProviders(botId)?.catch(() => undefined)
}

export function createBotItemDispatchHolds(
  getBotItems: () => {
    itemWrites: { value: number }
    existingStore: (create: boolean) => Promise<{
      activeCleanupHolds: (input: {
        dispatches: readonly string[]
        prs: readonly string[]
        automations: readonly string[]
      }) => Promise<{ verified: boolean; dispatches: Iterable<string> }>
    } | null>
  }
) {
  return {
    writeRevision: () => getBotItems().itemWrites.value,
    readHeldDispatches: async (dispatchIds: readonly string[]) => {
      try {
        const store = await getBotItems().existingStore(false)
        if (!store) {
          return new Set<string>()
        }
        const holds = await store.activeCleanupHolds({
          dispatches: dispatchIds,
          prs: [],
          automations: []
        })
        return holds.verified ? new Set(holds.dispatches) : ('unverified' as const)
      } catch {
        return 'unverified' as const
      }
    }
  }
}

export function computeNextProjectBoundBotMcpScopes(
  prev: ProjectBoundBotMcpScopesSnapshot | null,
  bots: readonly Bot[],
  store: BotProjectRuntimeEnvStore | undefined
): {
  next: ProjectBoundBotMcpScopesSnapshot
  changedBotIds: string[]
  homeKeysChanged: boolean
} {
  const next = snapshotProjectBoundBotMcpScopes(bots, store)
  const diff = diffProjectBoundBotMcpScopes(prev, next)
  return { next, ...diff }
}
