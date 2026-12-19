import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type {
  MemorySessionRole,
  MemoryTurnMessage
} from '../../shared/memory-providers/memory-provider-schemas'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { readTurnEndedItems } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { extractMemoryTurnMessagesFromItems } from './memory-turn-payloads'

export type MemoryTurnCompletionHost = Pick<
  StructuredAgentSessionHost,
  'subscribeTurnCompletions' | 'journalReads'
> & {
  deps: { store: { getRecord: (sessionId: string) => AgentSessionRecord | null | undefined } }
}

export type MemoryTurnCompletionOptions = {
  resolveWorkspacePath?: (workspaceId: string) => Promise<string | undefined>
  readSessionRole?: (sessionId: string) => MemorySessionRole | undefined
}

export function attachMemoryTurnCompletion(
  coordinator: {
    hasExternalMemory(): boolean
    afterTurnRetain(input: {
      sessionId: string
      lineageRootId?: string
      workspaceId: string
      launchDirectory?: string
      turnId: string
      messages: readonly MemoryTurnMessage[]
      outcome?: string
      sessionRole?: MemorySessionRole
    }): Promise<void>
    trackPendingRetain?<T>(sessionId: string, run: () => Promise<T>): Promise<T>
  },
  host: MemoryTurnCompletionHost,
  options?: MemoryTurnCompletionOptions
): () => void {
  return host.subscribeTurnCompletions({
    id: 'memory-runtime-retain',
    emit: (event) => {
      if (event.type !== 'completion' || !coordinator.hasExternalMemory()) {
        return
      }
      const { sessionId, turnId, outcome } = event.completion
      const record = host.deps.store.getRecord(sessionId)
      if (!record) {
        return
      }
      const retain = async () => {
        const reads = await host.journalReads(sessionId)
        const rows = await readTurnEndedItems(reads, turnId, null)
        const messages = extractMemoryTurnMessagesFromItems(rows.items)
        const launchDirectory = options?.resolveWorkspacePath
          ? await options.resolveWorkspacePath(record.location.workspaceId).catch(() => undefined)
          : undefined
        await coordinator.afterTurnRetain({
          sessionId,
          workspaceId: record.location.workspaceId,
          launchDirectory,
          turnId,
          messages,
          outcome,
          sessionRole: options?.readSessionRole?.(sessionId)
        })
      }
      const run = coordinator.trackPendingRetain
        ? coordinator.trackPendingRetain(sessionId, retain)
        : retain()
      void run.catch((error: unknown) => {
        console.warn('[memory-providers] async turn completion retain failed:', error)
      })
    }
  })
}
