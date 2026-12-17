import type { Bot } from '../../shared/bot-types'
import {
  diffProjectBoundBotMcpScopes,
  snapshotProjectBoundBotMcpScopes,
  type ProjectBoundBotMcpScopesSnapshot
} from './bot-project-session-context'
import type { BotProjectRuntimeEnvStore } from './bot-project-runtime-env'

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
