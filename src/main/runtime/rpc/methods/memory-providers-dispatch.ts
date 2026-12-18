import { MemoryProvidersDispatchToolsParams } from '../../../../shared/rpc-contract/memory-providers-params'
import { SHARE_SELF } from '../../../../shared/bots/bot-share-rpc-methods'
import type {
  DispatchAccessFailureReason,
  DispatchAccessTrust
} from '../../../memory-providers/memory-dispatch-access'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { isPersonRpcCaller } from '../callers/rpc-caller-identity'
import { defineMethod, type RpcContext } from '../core'

const refused = (reason: DispatchAccessFailureReason, message: string) => ({
  ok: false as const,
  reason,
  message
})

function isWorkerSession(
  service: MemoryProviderService,
  context: RpcContext,
  sessionId: string
): boolean {
  if (sessionId.startsWith('terminal-worker:') || service.getWorkerMemoryBinding(sessionId)) {
    return true
  }
  try {
    const db = context.runtime.getOrchestrationDb()
    return Boolean(
      db.db
        .prepare(`SELECT 1 FROM dispatch_contexts WHERE assignee_orca_session_id = ? LIMIT 1`)
        .get(sessionId)
    )
  } catch {
    return false
  }
}

export const MEMORY_PROVIDER_DISPATCH_METHODS = [
  defineMethod({
    name: 'memoryProviders.dispatchTools',
    permission: 'workspace',
    share: SHARE_SELF,
    params: MemoryProvidersDispatchToolsParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const sessionCaller = sessionCallerOf(context.orchestrationCaller)
      let trust: DispatchAccessTrust
      if (sessionCaller) {
        if (isWorkerSession(service, context, sessionCaller.sessionId)) {
          return refused('worker_caller', 'Worker sessions cannot use the dispatch verifier entry.')
        }
        trust = { kind: 'bot', sessionId: sessionCaller.sessionId }
      } else if (isPersonRpcCaller(context)) {
        const scope = context.callerScope
        if (scope?.kind === 'bot-share') {
          trust = {
            kind: 'user',
            accountId: scope.accountId,
            via: 'share',
            sharedBotId: scope.botId
          }
        } else if (scope?.kind === 'owner' || scope === undefined) {
          trust = { kind: 'user', accountId: service.defaultActorId(), via: 'owner' }
        } else {
          return refused(
            'invalid_caller',
            'The dispatch verifier entry requires a user or the original main Bot.'
          )
        }
      } else {
        return refused(
          'invalid_caller',
          'The dispatch verifier entry requires a user or the original main Bot.'
        )
      }
      return service.resolveDispatchMemoryTools({ trust, dispatchId: params.dispatchId })
    }
  })
]
