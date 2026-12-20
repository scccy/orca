import type { Bot } from '../../shared/bot-types'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import type {
  MemoryScopeCaller,
  MemoryScopePermissions,
  MemorySessionRole
} from '../../shared/memory-providers/memory-provider-schemas'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { resolveDispatchBotIdFor } from './memory-provider-bot-identity'
import { resolveBindingDispatchIdentity } from './memory-dispatch-identity'
import { hasOrchestratedWorkerSession } from './scope-project-identity'
import { applyChatIsolation } from './memory-chat-isolation'
import {
  configured,
  MEMORY_ROLE_PERMISSIONS,
  memoryLineageRoot,
  roleProjectLinkPermissions,
  type ResolvedBotScope,
  type ResolvedScopeInput,
  type ScopeResolverDeps,
  type ScopeResolverSessionInput,
  workerDispatchPermissions,
  workspaceOwnerBot
} from './memory-scope-resolution'
import type { ScopeIdentityFields } from './scope-context-builder'
import { lookupTrustedWorkerIdentity, type TrustedWorkerIdentity } from './trusted-worker-identity'

const NO_PERMISSIONS: MemoryScopePermissions = {
  botPrivate: 'none',
  botProject: 'none',
  projectShared: 'none',
  sessionScratch: 'none'
}

type ResolveKey = (directory: string) => Promise<{ projectKey: string; repoRoot: string }>

export type ScopeResolutionPathsDeps = {
  deps: ScopeResolverDeps
  projectIdentity: (
    bot: Bot,
    input: ResolvedScopeInput,
    isBotHome: boolean,
    resolveKey: ResolveKey
  ) => Promise<{
    projectKey?: string
    projectName?: string
    repoRoot?: string
    worktreeId?: string
    isMainWorktree?: boolean
    branch?: string
  }>
  buildScope: (
    bot: Bot,
    input: ResolvedScopeInput,
    projectInfo: {
      projectKey?: string
      projectName?: string
      repoRoot?: string
      worktreeId?: string
      isMainWorktree?: boolean
      branch?: string
    },
    sessionRole: MemorySessionRole,
    permissions: MemoryScopePermissions,
    identity?: ScopeIdentityFields
  ) => ResolvedBotScope['ctx']
}

function worktreeIdentityFields(projectInfo: {
  worktreeId?: string
  isMainWorktree?: boolean
  branch?: string
}): ScopeIdentityFields {
  return {
    ...(projectInfo.worktreeId ? { worktreeId: projectInfo.worktreeId } : {}),
    ...(projectInfo.isMainWorktree !== undefined
      ? { isMainWorktree: projectInfo.isMainWorktree }
      : {}),
    ...(projectInfo.branch ? { branch: projectInfo.branch } : {})
  }
}

export async function resolveBoundScope(
  paths: ScopeResolutionPathsDeps,
  binding: NonNullable<ReturnType<NonNullable<ScopeResolverDeps['getWorkerMemoryBinding']>>>,
  input: ScopeResolverSessionInput,
  purpose: 'inspect' | 'runtime' | 'recall',
  bots: readonly Bot[],
  sessionRecord: ReturnType<NonNullable<ScopeResolverDeps['getSessionRecord']>>,
  resolveKey: ResolveKey,
  options?: { allowSettledBinding?: boolean }
): Promise<ResolvedBotScope | null> {
  if (!binding.active) {
    return null
  }
  if (
    resolveDispatchBotIdFor(
      paths.deps,
      binding.dispatchId,
      options?.allowSettledBinding ? { allowSettled: true } : undefined
    ) !== binding.botId
  ) {
    return null
  }
  const identity = resolveBindingDispatchIdentity(paths.deps, binding)
  if (!identity) {
    return null
  }
  const boundBot = bots.find((candidate) => candidate.id === binding.botId) ?? null
  if (!boundBot || (purpose !== 'inspect' && !configured(boundBot))) {
    return null
  }
  if (purpose === 'recall' && boundBot.externalMemory?.autoInjectMode === 'manual') {
    return null
  }
  const workspaceId =
    input.workspaceId ??
    sessionRecord?.location.workspaceId ??
    binding.worktreeId ??
    folderWorkspaceKey(boundBot.folderWorkspaceId)
  const resolvedInput: ResolvedScopeInput = {
    ...input,
    workspaceId,
    launchDirectory: input.launchDirectory ?? binding.launchDirectory,
    sessionRole: 'worker-dispatch',
    lineageRootId:
      input.lineageRootId ??
      sessionRecord?.lineageRootId ??
      memoryLineageRoot(
        input.sessionId,
        sessionRecord?.forkedFrom?.sessionId,
        paths.deps.getSessionRecord
      )
  }
  const projectInfo = await paths.projectIdentity(boundBot, resolvedInput, false, resolveKey)
  const worktreeIdentity = worktreeIdentityFields(projectInfo)
  const permissions = await workerDispatchPermissions(
    paths.deps,
    boundBot,
    projectInfo.projectKey,
    resolveKey
  )
  if (!permissions && purpose !== 'inspect') {
    return null
  }
  const chatIsolation = applyChatIsolation(
    paths.deps,
    {
      sessionId: input.sessionId,
      ...(resolvedInput.lineageRootId ? { lineageRootId: resolvedInput.lineageRootId } : {}),
      sessionRole: 'worker-dispatch'
    },
    permissions ?? NO_PERMISSIONS
  )
  return {
    bot: boundBot,
    bindingInstanceId: binding.instanceId,
    ctx: paths.buildScope(
      boundBot,
      resolvedInput,
      projectInfo,
      'worker-dispatch',
      chatIsolation.permissions,
      {
        ...worktreeIdentity,
        ...identity,
        caller: { kind: 'worker', id: input.sessionId },
        ...(chatIsolation.chat ? { chat: chatIsolation.chat } : {})
      }
    )
  }
}

export async function resolveUnboundScope(
  paths: ScopeResolutionPathsDeps,
  input: ScopeResolverSessionInput,
  purpose: 'inspect' | 'runtime' | 'recall',
  bots: readonly Bot[],
  sessionRecord: ReturnType<NonNullable<ScopeResolverDeps['getSessionRecord']>>,
  resolveKey: ResolveKey
): Promise<ResolvedBotScope | null> {
  const workspaceId =
    input.workspaceId ??
    sessionRecord?.location.workspaceId ??
    (() => {
      const matched = bots.find((candidate) => candidate.chatSessionId === input.sessionId)
      return matched ? folderWorkspaceKey(matched.folderWorkspaceId) : undefined
    })()
  if (!workspaceId) {
    return null
  }
  const resolvedInput: ResolvedScopeInput = {
    ...input,
    workspaceId,
    lineageRootId:
      input.lineageRootId ??
      sessionRecord?.lineageRootId ??
      memoryLineageRoot(
        input.sessionId,
        sessionRecord?.forkedFrom?.sessionId,
        paths.deps.getSessionRecord
      )
  }
  const lookup = createBotLookupIndex(() => bots)
  const directBot = lookup.byHome(workspaceId)
  const trustedWorker = lookupTrustedWorkerIdentity(paths.deps, resolvedInput, bots)
  const trustedWorkerBot = trustedWorker?.bot ?? null
  const db = paths.deps.getOrchestrationDb?.() ?? null
  if (!trustedWorkerBot && db && hasOrchestratedWorkerSession(db, resolvedInput)) {
    return null
  }
  let bot: Bot | null = trustedWorkerBot
  let sessionRole: MemorySessionRole = trustedWorkerBot
    ? 'worker-dispatch'
    : (resolvedInput.sessionRole ?? 'bot-chat')
  let caller: MemoryScopeCaller | undefined
  let dispatchIdentity: Partial<
    Pick<TrustedWorkerIdentity, 'dispatchId' | 'runId' | 'worktreeId'>
  > = {}
  if (trustedWorker) {
    caller = { kind: 'worker', id: input.sessionId }
    dispatchIdentity = {
      ...(trustedWorker.worktreeId ? { worktreeId: trustedWorker.worktreeId } : {}),
      runId: trustedWorker.runId,
      dispatchId: trustedWorker.dispatchId
    }
  }
  if (!bot && directBot) {
    bot = directBot
    sessionRole = resolvedInput.sessionRole ?? 'bot-chat'
  }
  if (!bot) {
    bot = workspaceOwnerBot(paths.deps, resolvedInput, bots)
    if (bot) {
      sessionRole = resolvedInput.sessionRole ?? 'worker-dispatch'
    }
  }
  if (!bot) {
    return null
  }
  if (!caller && sessionRole === 'bot-chat' && bot.chatSessionId === input.sessionId) {
    caller = { kind: 'bot', id: bot.id }
  }
  if (purpose !== 'inspect' && !configured(bot)) {
    return null
  }
  if (purpose === 'recall' && bot.externalMemory?.autoInjectMode === 'manual') {
    return null
  }
  const projectInfo = await paths.projectIdentity(
    bot,
    resolvedInput,
    directBot !== null && sessionRole === 'bot-chat',
    resolveKey
  )
  const worktreeIdentity = worktreeIdentityFields(projectInfo)
  let permissions = { ...MEMORY_ROLE_PERMISSIONS[sessionRole] }
  if (sessionRole === 'worker-dispatch') {
    const workerPermissions = await workerDispatchPermissions(
      paths.deps,
      bot,
      projectInfo.projectKey,
      resolveKey
    )
    if (!workerPermissions) {
      if (purpose !== 'inspect') {
        return null
      }
      permissions = { ...NO_PERMISSIONS }
    } else {
      permissions = workerPermissions
    }
  } else {
    permissions = await roleProjectLinkPermissions(
      paths.deps,
      bot,
      projectInfo.projectKey,
      permissions,
      resolveKey
    )
  }
  const chatIsolation = applyChatIsolation(
    paths.deps,
    {
      sessionId: input.sessionId,
      ...(resolvedInput.lineageRootId ? { lineageRootId: resolvedInput.lineageRootId } : {}),
      sessionRole
    },
    permissions
  )
  permissions = chatIsolation.permissions
  return {
    bot,
    ctx: paths.buildScope(bot, resolvedInput, projectInfo, sessionRole, permissions, {
      ...worktreeIdentity,
      ...dispatchIdentity,
      ...(caller ? { caller } : {}),
      ...(chatIsolation.chat ? { chat: chatIsolation.chat } : {})
    })
  }
}
