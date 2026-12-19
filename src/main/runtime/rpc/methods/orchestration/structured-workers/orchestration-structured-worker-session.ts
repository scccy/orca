import { stampWorkerChatActsFor } from '../../../../../bots/team-share/bot-share-chats'
import {
  closeStructuredAgentSessionChild,
  type StructuredAgentSessionCloseOptions
} from '../../../../agent-session/lifecycle/structured-agent-session-close'
/** Create structured workers directly; attach is not readiness, so hold the preamble until the agent takes it.
 * Open dispatches retain agents through the idle sweep; settled workers rest and restart on mail. The preamble is a turn, never keystrokes. */

import { randomUUID } from 'node:crypto'
import { isDefinitiveAgentSessionCreateRefusal } from '../../../../../../shared/agent-session/failures/agent-session-definitive-refusal'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { antigravityListedFamilySelection } from '../../../../../acp/acp-dialects/antigravity-dialect'
import type { AgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { mintAgentSessionOperationId } from '../../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { structuredPointerCallerKey } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import {
  resolveStructuredWorkerIdentity,
  structuredWorkerSession
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  structuredWorkerHostScope,
  structuredWorkerIdentities,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation,
  type StructuredWorkerIdentity
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import type { NewChatTabPerson } from '../../../../../bots/team-share/teammate-rules'
import { createStructuredAgentSessionForWorktree } from '../../structured-sessions/creation/structured-agent-session-create'

// The worker's handle, keyed by its root session: a reused worker outlives the Dispatch that created it.
// Its mail waits on journal edges only while mail is parked, through that mail's own watch.
const handlesBySessionId = new Map<string, string>()

/** Every stop/release/abandon must drop identity and parked mail across the worker's /clear lineage, even after restart lost its binding. */
export async function releaseStructuredWorkerSession(
  workerSessionId: string | null | undefined,
  runtime?: Pick<OrcaRuntimeService, 'forgetStructuredSessionMail'> & {
    memoryProviders?: Pick<OrcaRuntimeService['memoryProviders'], 'releaseWorkerMemorySession'>
  }
): Promise<void> {
  if (!workerSessionId) {
    return
  }
  const sessions = structuredWorkerSession({ sessionId: workerSessionId }).lineage
  for (const sessionId of sessions) {
    try {
      await runtime?.memoryProviders?.releaseWorkerMemorySession(sessionId, {
        lineageRootId: workerSessionId,
        reason: 'released'
      })
    } catch (error) {
      console.warn('[orchestration] failed to release worker memory session:', error)
    }
  }
  const handle = handlesBySessionId.get(workerSessionId)
  if (handle) {
    handlesBySessionId.delete(workerSessionId)
    structuredWorkerIdentities.forget(handle)
  }
  if (!runtime?.forgetStructuredSessionMail) {
    return
  }
  for (const sessionId of sessions) {
    runtime.forgetStructuredSessionMail(sessionId)
  }
}

/** Bind a worker's session once; creation and reuse share it, so a worker given new work after abandon is released again. */
function ensureStructuredWorkerSessionBinding(
  identity: Pick<StructuredWorkerIdentity, 'sessionId' | 'handle'>
): void {
  if (!handlesBySessionId.has(identity.sessionId)) {
    handlesBySessionId.set(identity.sessionId, identity.handle)
  }
}

/** A reused worker's chat may have outlived its binding (abandon releases it); bind it again. */
export function rebindReusedStructuredWorker(
  handle: string,
  db: OrchestrationDb,
  runtime?: Pick<OrcaRuntimeService, 'memoryProviders'>
): void {
  const identity = resolveStructuredWorkerIdentity(handle, db)
  if (identity) {
    ensureStructuredWorkerSessionBinding(identity)
    const row = db.db
      .prepare(
        `SELECT id FROM dispatch_contexts
          WHERE assignee_orca_session_id = ? ORDER BY created_at DESC LIMIT 1`
      )
      .get(identity.sessionId)
    const dispatchId =
      row && typeof row === 'object' && 'id' in row && typeof row.id === 'string' ? row.id : null
    if (dispatchId && runtime?.memoryProviders) {
      const botId = runtime.memoryProviders.resolveDispatchBotId(dispatchId)
      void runtime.memoryProviders.bindWorkerMemory({
        sessionId: identity.sessionId,
        dispatchId,
        botId,
        kind: 'structured',
        ...(identity.agent ? { agent: identity.agent } : {}),
        worktreeId: identity.worktreeId
      })
    }
  }
}

/** A chat lists a leveled id's family with a level picker, so seed that row while the chat is at
 *  rest (#46913); without a saved listing to prove the family, the id stays. */
async function seedListedAntigravityFamily(
  host: StructuredAgentSessionHost,
  record: AgentSessionRecord
): Promise<Readonly<Record<string, string>> | undefined> {
  const { sessionId, provider, lease, options: requested } = record
  const listed =
    provider === 'antigravity' ? host.deps.modelCatalog?.peek(sessionId)?.models : undefined
  const options = requested && listed && antigravityListedFamilySelection(requested, listed)
  if (!options) {
    return requested
  }
  // agy accepts the level id too, so a refused rewrite keeps it rather than failing the start.
  try {
    const { options: seeded } = await host.deps.store.replaceSessionOptions({
      sessionId,
      fence: lease.runtimeFence,
      options,
      now: Date.now()
    })
    host.reads.publishStatus(sessionId)
    return seeded
  } catch (error) {
    console.warn("[orchestration] kept a worker's Antigravity level id", sessionId, error)
    return requested
  }
}

/** Whom a new worker chat acts for, stamped before it is founded, once its host can tell it is new. */
async function stampWorkerChat(
  runtime: OrcaRuntimeService,
  worktreeId: string,
  sessionId: string,
  dispatchId: string
): Promise<void> {
  const dispatch = runtime.getOrchestrationDb().getDispatchContextById(dispatchId)
  if (dispatch) {
    await runtime.ensureStructuredAgentSessionHost()
    stampWorkerChatActsFor(runtime, worktreeId, sessionId, dispatch.starter_person ?? 'owner')
  }
}

export async function createStructuredWorkerSession(args: {
  runtime: OrcaRuntimeService
  worktreeId: string
  agent: TuiAgent
  dispatchId: string
  /** The dispatch's model, effort and inherited chat permission seeds. */
  options?: Readonly<Record<string, string>>
  person: NewChatTabPerson
}): Promise<{
  identity: StructuredWorkerIdentity
  host: StructuredAgentSessionHost
  /** The lease the create was admitted at. */
  fence: number
  /** The provider options the session launches with: the dispatch's model seed and explicit overrides replacing any other model's saved selection, or the host's new-chat seed when no model is named. */
  options?: Readonly<Record<string, string>>
}> {
  const sessionId = randomUUID()
  // Register before attach builds child env or missing ORCA_TERMINAL_HANDLE can misroute orchestration to the coordinator.
  // Assert the provisional local scope against the created record; discard non-local sessions.
  const identity = structuredWorkerIdentities.register({
    handle: mintStructuredWorkerHandle(),
    sessionId,
    agent: args.agent,
    paneKey: mintStructuredWorkerPaneKey(sessionId),
    processIncarnation: structuredWorkerProcessIncarnation(sessionId),
    worktreeId: args.worktreeId,
    hostScope: { kind: 'local', hostId: 'local' }
  })
  let created: Awaited<ReturnType<typeof createStructuredAgentSessionForWorktree>> | undefined
  try {
    const memoryProviders = args.runtime.memoryProviders
    if (memoryProviders) {
      const botId = memoryProviders.resolveDispatchBotId(args.dispatchId)
      await memoryProviders.bindWorkerMemory({
        sessionId,
        dispatchId: args.dispatchId,
        botId,
        kind: 'structured',
        agent: args.agent,
        worktreeId: args.worktreeId
      })
    }
    await stampWorkerChat(args.runtime, args.worktreeId, sessionId, args.dispatchId)
    created = await createStructuredAgentSessionForWorktree({
      runtime: args.runtime,
      ensureHost: async () => {
        await args.runtime.ensureStructuredAgentSessionHost()
        return requireInstalledHost()
      },
      caller: { callerKey: structuredPointerCallerKey(args.dispatchId) },
      envelope: {
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: null,
        // prepare supplies the host attach fingerprint; this in-process id has no replayed RPC create intent.
        payloadFingerprint: ''
      },
      worktree: `id:${args.worktreeId}`,
      agent: args.agent,
      person: args.person,
      // Absent, the host seeds the user's saved selection — the same fallback a chat gets.
      ...(args.options ? { options: args.options } : {}),
      // A named model replaces the saved selection so another model's options cannot ride along.
      ...(args.options?.model ? { optionsMode: 'replace-model-selection' as const } : {}),
      // Dispatching a worker is background work; it must not pull the surface away from the user.
      atRest: true,
      activate: false
    })
    if (!created.ok) {
      throw new OrchestrationError(
        'agent_unconfigured',
        `The structured ${args.agent} session for this worker was refused: ${created.refusal.message}`
      )
    }
    const host = requireInstalledHost()
    const record = host.deps.store.requireWritableRecord(sessionId)
    if (!record || !structuredWorkerHostScope(record.location)) {
      throw new OrchestrationError(
        'agent_unconfigured',
        'A structured worker must run on the local execution host outside WSL.'
      )
    }
    const options = await seedListedAntigravityFamily(host, record)
    ensureStructuredWorkerSessionBinding(identity)
    return { identity, host, fence: created.value.fence, options }
  } catch (error) {
    // Failed post-create starts must retire the otherwise unowned live provider child.
    structuredWorkerIdentities.forget(identity.handle)
    await args.runtime.memoryProviders?.releaseWorkerMemorySession?.(sessionId, {
      reason: 'create_failed'
    })
    if (structuredCreateMayHaveCommitted(created)) {
      await discardStructuredWorkerSession(sessionId, args.runtime)
    }
    throw error
  }
}

/** Only definitive refusal proves no session exists. Unknown/throws after attach may leave a live child and tab, so attempt cleanup. */
function structuredCreateMayHaveCommitted(
  created: Awaited<ReturnType<typeof createStructuredAgentSessionForWorktree>> | undefined
): boolean {
  return !created || created.ok || !isDefinitiveAgentSessionCreateRefusal(created.refusal.code)
}

/** Failed starts close the child, hide its durable tab, then retire its live tab only after successful close.
 * Keep the tab reachable if close throws. Later authority/preamble failures also use this cleanup. */
export async function discardStructuredWorkerSession(
  sessionId: string,
  runtime: NonNullable<StructuredAgentSessionCloseOptions['runtime']>
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const outcome = await closeStructuredAgentSessionChild(sessionId, { runtime })
  if (!outcome.stopped) {
    console.warn(
      '[orchestration] failed to discard a half-started structured worker',
      sessionId,
      outcome.reason
    )
  }
}

export {
  preambleDispatchState,
  sendStructuredWorkerPreamble
} from './orchestration-structured-worker-preamble'

function requireInstalledHost(): StructuredAgentSessionHost {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new OrchestrationError(
      'agent_unconfigured',
      'Structured agent sessions are unavailable on this runtime.'
    )
  }
  return host
}
