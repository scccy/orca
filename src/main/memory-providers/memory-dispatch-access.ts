import type { Bot } from '../../shared/bot-types'
import type {
  MemoryScopeContext,
  MemoryScopePermissions
} from '../../shared/memory-providers/memory-provider-schemas'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botSharedWithAccount } from '../bots/team-share/bot-share-access'
import {
  readDispatchRecord,
  resolveDispatchCreatorBotId,
  resolveDispatchCreatorBot
} from './memory-dispatch-identity'
import {
  botOwnProjectKeys,
  hasVerifiedProjectLink,
  resolveProjectKeyForDirectory,
  type ScopeResolverDeps
} from './memory-scope-resolution'
import { concretePermissions, type DispatchMemoryBindingRecord } from './memory-dispatch-bindings'
import { hasAnyMemoryPermission } from './memory-upstream-config-match'
import { intersectMemoryPermissions } from './worker-terminal-memory-channels'

export type DispatchAccessTrust =
  | { kind: 'bot'; sessionId: string }
  | { kind: 'user'; accountId: string; via: 'owner' | 'share'; sharedBotId?: string }

export type DispatchAccessFailureReason =
  | 'invalid_dispatch'
  | 'invalid_caller'
  | 'worker_caller'
  | 'caller_not_allowed'
  | 'project_not_authorized'
  | 'provider_unavailable'
  | 'tools_unavailable'

export type DispatchAccessResult =
  | {
      ok: true
      bot: Bot
      dispatchId: string
      runId: string
      ctx: MemoryScopeContext
      binding: DispatchMemoryBindingRecord
    }
  | { ok: false; reason: DispatchAccessFailureReason; message: string }

export type DispatchAccessDeps = ScopeResolverDeps & {
  getWorkerMemoryBinding?: (sessionId: string) => unknown
  getDispatchBinding?: (dispatchId: string) => DispatchMemoryBindingRecord | undefined
}

function fail(reason: DispatchAccessFailureReason, message: string): DispatchAccessResult {
  return { ok: false, reason, message }
}

function isWorkerSession(deps: DispatchAccessDeps, sessionId: string): boolean {
  if (sessionId.startsWith('terminal-worker:')) {
    return true
  }
  if (deps.getWorkerMemoryBinding?.(sessionId)) {
    return true
  }
  const db = deps.getOrchestrationDb?.()
  if (!db) {
    return false
  }
  try {
    return Boolean(
      db.db
        .prepare(`SELECT 1 FROM dispatch_contexts WHERE assignee_orca_session_id = ? LIMIT 1`)
        .get(sessionId)
    )
  } catch {
    return false
  }
}

function botSessionMatchesHome(deps: DispatchAccessDeps, bot: Bot, sessionId: string): boolean {
  const record = deps.getSessionRecord?.(sessionId)
  return record?.location.workspaceId === folderWorkspaceKey(bot.folderWorkspaceId)
}

function bindingMatchesRecord(
  binding: DispatchMemoryBindingRecord,
  botId: string,
  dispatchId: string,
  record: { runId: string; worktreeId?: string }
): boolean {
  return (
    binding.botId === botId &&
    binding.dispatchId === dispatchId &&
    binding.runId === record.runId &&
    (!binding.worktreeId || !record.worktreeId || binding.worktreeId === record.worktreeId) &&
    binding.projectKey.length > 0 &&
    binding.providerId.length > 0 &&
    concretePermissions(binding.permissions)
  )
}

/** Rebuilds a dispatch target and its authorized caller from trusted records and the original binding. */
export async function resolveDispatchAccess(
  deps: DispatchAccessDeps,
  trust: DispatchAccessTrust,
  dispatchId: string
): Promise<DispatchAccessResult> {
  if (!dispatchId.trim()) {
    return fail('invalid_dispatch', 'A dispatch reference is required.')
  }
  const record = readDispatchRecord(deps, dispatchId)
  if (!record || !record.runId) {
    return fail('invalid_dispatch', 'The dispatch record could not be found.')
  }
  const creatorBotId = resolveDispatchCreatorBotId(deps, record.creatorOrcaSessionId)
  if (!creatorBotId) {
    return fail('invalid_dispatch', 'The dispatch does not belong to a trusted main Bot.')
  }
  const target = resolveDispatchCreatorBot(deps, record)
  if (!target) {
    return fail('invalid_dispatch', 'The dispatch main Bot is unavailable.')
  }
  const binding = deps.getDispatchBinding?.(dispatchId)
  if (!binding) {
    return fail('invalid_dispatch', 'The dispatch has no recorded memory binding.')
  }
  if (!bindingMatchesRecord(binding, target.id, dispatchId, record)) {
    return fail('invalid_dispatch', 'The dispatch memory binding conflicts with trusted records.')
  }
  const ownKeys = await botOwnProjectKeys(deps, target, (directory) =>
    resolveProjectKeyForDirectory(deps, directory)
  )
  const linkBinding = { providerId: binding.providerId, botConfig: binding.botConfig }
  const ownMatch = ownKeys.has(binding.projectKey)
  const linkedMatch = new Set(target.externalMemory?.linkedProjectKeys ?? []).has(
    binding.projectKey
  )
  const projectLinked = await hasVerifiedProjectLink(deps, target, binding.projectKey, linkBinding)
  const snapshot = binding.permissions
  const hasProjectGrant = snapshot.botProject !== 'none' || snapshot.projectShared !== 'none'
  if (!projectLinked || !hasProjectGrant || (!ownMatch && !linkedMatch)) {
    return fail(
      'project_not_authorized',
      'The caller is not authorized for the original dispatch project.'
    )
  }

  let permissions: MemoryScopePermissions
  let caller: NonNullable<MemoryScopeContext['caller']>
  let sessionId: string
  const actorId = deps.defaultActorId?.()?.trim() || 'owner'
  if (trust.kind === 'bot') {
    if (isWorkerSession(deps, trust.sessionId)) {
      return fail('worker_caller', 'A Worker session cannot act as the accepted verifier.')
    }
    const callerBot = deps.bots().find((candidate) => candidate.chatSessionId === trust.sessionId)
    if (!callerBot || callerBot.id !== target.id) {
      return fail('caller_not_allowed', 'Only the original main Bot can verify its own dispatch.')
    }
    if (!botSessionMatchesHome(deps, callerBot, trust.sessionId)) {
      return fail('invalid_caller', 'The main Bot session record does not match the original Bot.')
    }
    if (!ownMatch || snapshot.botProject === 'none') {
      return fail(
        'project_not_authorized',
        'The main Bot no longer owns the original dispatch project.'
      )
    }
    permissions = intersectMemoryPermissions(snapshot, {
      botPrivate: 'rw',
      botProject: ownMatch && projectLinked ? 'rw' : 'none',
      projectShared: projectLinked ? 'ro' : 'none',
      sessionScratch: 'none'
    })
    if (!hasAnyMemoryPermission(permissions)) {
      return fail(
        'project_not_authorized',
        'The original dispatch scope does not allow main Bot verification access.'
      )
    }
    caller = { kind: 'bot', id: target.id }
    sessionId = trust.sessionId
  } else {
    if (trust.via === 'share') {
      if (
        !botSharedWithAccount(deps.bots(), { botId: target.id, accountId: trust.accountId }) ||
        (trust.sharedBotId !== undefined && trust.sharedBotId !== target.id)
      ) {
        return fail('caller_not_allowed', 'The user is not a verifier of the original Bot.')
      }
    }
    if (snapshot.projectShared === 'none') {
      return fail(
        'project_not_authorized',
        'The original dispatch scope does not allow shared project access.'
      )
    }
    permissions = intersectMemoryPermissions(snapshot, {
      botPrivate: 'none',
      botProject: 'none',
      projectShared: projectLinked ? 'ro' : 'none',
      sessionScratch: 'none'
    })
    if (!hasAnyMemoryPermission(permissions)) {
      return fail(
        'project_not_authorized',
        'The original dispatch scope does not allow shared project access.'
      )
    }
    caller = { kind: 'user', id: trust.accountId }
    sessionId = `dispatch-verifier:${dispatchId}:${trust.accountId}`
  }

  const ctx: MemoryScopeContext = {
    botId: target.id,
    botName: target.name,
    actorId,
    projectKey: binding.projectKey,
    ...(binding.projectName ? { projectName: binding.projectName } : {}),
    ...(binding.repoRoot ? { repoRoot: binding.repoRoot } : {}),
    ...(binding.worktreeId ? { worktreeId: binding.worktreeId } : {}),
    runId: binding.runId,
    dispatchId,
    caller,
    sessionId,
    lineageRootId: sessionId,
    sessionRole: 'bot-chat',
    permissions
  }
  return { ok: true, bot: target, dispatchId, runId: binding.runId, ctx, binding }
}
