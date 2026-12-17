import type { AgentMessageSource } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { readAgentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureDetailText,
  quotedProviderDetail
} from '../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { mintAgentSessionOperationId } from '../../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { structuredPointerCallerKey } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import {
  sendAgentTurn,
  type StructuredAgentTurnHost
} from '../../../../orchestration/turn-delivery/send-agent-turn'

/** A submission reason as a clause: host sentences end in a period, legacy markers do not. */
function reasonClause(reason: string | null | undefined): string {
  return (reason ?? 'no reason given').replace(/[.\s]+$/, '')
}

/** What a preamble send reads of the host. */
type StructuredWorkerPreambleHost = StructuredAgentTurnHost & {
  reads: Pick<StructuredAgentSessionHost['reads'], 'agentStarting'>
  deps: {
    store: Pick<
      StructuredAgentSessionHost['deps']['store'],
      'selectWritableRecord' | 'requireWritableRecord'
    >
  }
}

/** Delivers the dispatch preamble as the worker's first turn. `pending`: the worker's agent had
 *  not taken it within the wait; the host still holds it for that agent, and never re-sends it.
 *  `starting`: likewise held, because that agent is still starting. */
export async function sendStructuredWorkerPreamble(args: {
  host: StructuredWorkerPreambleHost
  sessionId: string
  dispatchId: string
  preamble: string
  /** Who the task is from (`dispatchTaskSource`), shown on the worker's turn. */
  from: AgentMessageSource
  /** The worker start's readiness budget, which the agent's start counts against. */
  budgetMs?: number
}): Promise<'accepted' | 'pending' | 'starting'> {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: args.preamble }],
    from: args.from
  }
  if (args.host.deps.store.selectWritableRecord(args.sessionId).kind === 'missing') {
    throw new Error('The structured worker session has no durable record to dispatch into.')
  }
  const fence = args.host.deps.store.requireWritableRecord(args.sessionId).lease.runtimeFence
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host: args.host,
    sessionId: args.sessionId,
    callerKey: structuredPointerCallerKey(args.dispatchId),
    ...(args.budgetMs === undefined ? {} : { budgetMs: args.budgetMs }),
    turn: {
      body,
      delivery: 'now',
      operationId: mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: fence
    }
  })
  if (outcome.kind === 'refused') {
    throw new Error(`The dispatch preamble was refused: ${outcome.refusal.message}`)
  }
  const state = outcome.kind === 'queued' ? 'pending' : preambleDispatchState(outcome.submission)
  return state === 'pending' && args.host.reads.agentStarting(args.sessionId) ? 'starting' : state
}

/** A sent preamble's verdict: acknowledged, or held for its agent; anything else throws. */
export function preambleDispatchState(
  submission: AgentJournalSubmission | undefined
): 'accepted' | 'pending' {
  if (submission?.dispatchState === 'accepted' || submission?.dispatchState === 'pending') {
    return submission.dispatchState
  }
  if (submission?.dispatchState === 'rejected') {
    const fact = readAgentSessionFailureFact(submission.rejection)
    // Name the failure detail unless the reason already quotes it.
    const detail = agentSessionFailureDetailText(fact)
    const quoted = detail ? quotedProviderDetail(detail) : ''
    const detailClause =
      quoted && !submission.reason?.includes(quoted) ? ` Details: ${quoted}.` : ''
    // Definitive rejection gets a typed non-delivery code so the coordinator can retry without a duplicate turn.
    throw new OrchestrationError(
      'dispatch_preamble_undelivered',
      `The dispatch preamble was not delivered${
        submission.rejection ? ` (${submission.rejection.kind})` : ''
      }: ${reasonClause(submission.reason)}.${detailClause}`,
      fact
        ? {
            failureKind: fact.kind,
            ...(fact.agentUpdate ? { agentUpdate: fact.agentUpdate } : {}),
            ...(detail ? { failureDetail: detail } : {})
          }
        : undefined
    )
  }
  // Only accepted proves delivery; adapter/transport unknown requires an outcome_unknown receipt that tells the coordinator to inspect.
  throw new OrchestrationError(
    'operation_unknown',
    `The dispatch preamble was submitted but not acknowledged (${submission?.dispatchState ?? 'unknown'}): ${reasonClause(submission?.reason)}.`
  )
}
