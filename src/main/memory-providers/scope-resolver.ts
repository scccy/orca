import type { Bot } from '../../shared/bot-types'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import type {
  MemoryScopePermissions,
  MemorySessionRole
} from '../../shared/memory-providers/memory-provider-schemas'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  hasOrchestratedWorkerSession,
  resolveProjectIdentityForScope
} from './scope-project-identity'
import {
  configured,
  lookupTrustedWorkerBot,
  MEMORY_ROLE_PERMISSIONS,
  memoryLineageRoot,
  resolveProjectKeyForDirectory,
  resolveWorkerInitiatingBot,
  type ResolvedBotScope,
  type ResolvedScopeInput,
  type ScopeResolverDeps,
  type ScopeResolverSessionInput,
  workerDispatchPermissions
} from './memory-scope-resolution'

export {
  hashGitCommonDirProjectKey,
  MEMORY_ROLE_PERMISSIONS,
  type ResolvedBotScope,
  type ScopeResolverDeps,
  type ScopeResolverSessionInput
} from './memory-scope-resolution'

const NO_PERMISSIONS: MemoryScopePermissions = {
  botPrivate: 'none',
  botProject: 'none',
  projectShared: 'none',
  sessionScratch: 'none'
}

export class ScopeResolver {
  constructor(private readonly deps: ScopeResolverDeps) {}

  hasExternalMemory(): boolean {
    return this.deps.bots().some(configured)
  }

  async resolve(
    input: ScopeResolverSessionInput,
    purpose: 'inspect' | 'runtime' | 'recall' = 'inspect'
  ): Promise<ResolvedBotScope | null> {
    const bots = this.deps.bots()
    if (bots.length === 0 || (purpose !== 'inspect' && !bots.some(configured))) {
      return null
    }
    const sessionRecord = this.deps.getSessionRecord?.(input.sessionId)
    const binding = this.deps.getWorkerMemoryBinding?.(
      input.sessionId,
      input.lineageRootId ?? sessionRecord?.lineageRootId
    )
    if (binding) {
      return this.resolveBinding(binding, input, purpose, bots, sessionRecord)
    }
    return this.resolveUnbound(input, purpose, bots, sessionRecord)
  }

  /** Computes canonical projectKey for an explicit directory (used by project KB sync and tests). */
  async resolveProjectKeyForDirectory(
    directory: string,
    fallbackProjectId?: string
  ): Promise<{ projectKey: string; repoRoot: string }> {
    return resolveProjectKeyForDirectory(this.deps, directory, fallbackProjectId)
  }

  private async resolveBinding(
    binding: NonNullable<ReturnType<NonNullable<ScopeResolverDeps['getWorkerMemoryBinding']>>>,
    input: ScopeResolverSessionInput,
    purpose: 'inspect' | 'runtime' | 'recall',
    bots: readonly Bot[],
    sessionRecord: ReturnType<NonNullable<ScopeResolverDeps['getSessionRecord']>>
  ): Promise<ResolvedBotScope | null> {
    if (!binding.active) {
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
          this.deps.getSessionRecord
        )
    }
    const projectInfo = await this.projectIdentity(boundBot, resolvedInput, false)
    const permissions = await workerDispatchPermissions(this.deps, boundBot, projectInfo.projectKey)
    if (!permissions && purpose !== 'inspect') {
      return null
    }
    return {
      bot: boundBot,
      ctx: this.buildScope(
        boundBot,
        resolvedInput,
        projectInfo,
        'worker-dispatch',
        permissions ?? NO_PERMISSIONS
      )
    }
  }

  private async resolveUnbound(
    input: ScopeResolverSessionInput,
    purpose: 'inspect' | 'runtime' | 'recall',
    bots: readonly Bot[],
    sessionRecord: ReturnType<NonNullable<ScopeResolverDeps['getSessionRecord']>>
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
          this.deps.getSessionRecord
        )
    }
    const lookup = createBotLookupIndex(() => bots)
    const directBot = lookup.byHome(workspaceId)
    let bot: Bot | null = null
    let sessionRole: MemorySessionRole = resolvedInput.sessionRole ?? 'bot-chat'

    if (purpose !== 'inspect') {
      const trustedWorkerBot = lookupTrustedWorkerBot(this.deps, resolvedInput, bots, lookup)
      if (trustedWorkerBot) {
        bot = trustedWorkerBot
        sessionRole = resolvedInput.sessionRole ?? 'worker-dispatch'
      }
      const db = this.deps.getOrchestrationDb?.() ?? null
      if (!bot && db && hasOrchestratedWorkerSession(db, resolvedInput)) {
        return null
      }
    }
    if (!bot && directBot) {
      bot = directBot
      sessionRole = resolvedInput.sessionRole ?? 'bot-chat'
    }
    if (!bot) {
      const workerBot = resolveWorkerInitiatingBot(this.deps, resolvedInput, bots, lookup, {
        allowWorkspaceFallback: purpose === 'inspect',
        trustedOnly: purpose !== 'inspect'
      })
      if (!workerBot) {
        return null
      }
      bot = workerBot
      sessionRole = resolvedInput.sessionRole ?? 'worker-dispatch'
    }
    if (purpose !== 'inspect' && !configured(bot)) {
      return null
    }
    if (purpose === 'recall' && bot.externalMemory?.autoInjectMode === 'manual') {
      return null
    }
    const projectInfo = await this.projectIdentity(
      bot,
      resolvedInput,
      directBot !== null && sessionRole === 'bot-chat'
    )
    let permissions = { ...MEMORY_ROLE_PERMISSIONS[sessionRole] }
    if (sessionRole === 'worker-dispatch') {
      const workerPermissions = await workerDispatchPermissions(
        this.deps,
        bot,
        projectInfo.projectKey
      )
      if (!workerPermissions) {
        if (purpose !== 'inspect') {
          return null
        }
        permissions = { ...NO_PERMISSIONS }
      } else {
        permissions = workerPermissions
      }
    }
    return { bot, ctx: this.buildScope(bot, resolvedInput, projectInfo, sessionRole, permissions) }
  }

  private async projectIdentity(bot: Bot, input: ResolvedScopeInput, isBotHome: boolean) {
    return resolveProjectIdentityForScope(bot, input, isBotHome, {
      getProjects: this.deps.getProjects,
      getRepo: this.deps.getRepo,
      getFolderWorkspace: this.deps.getFolderWorkspace,
      resolveWorktreePath: this.deps.resolveWorktreePath,
      resolveProjectKeyForDirectory: (directory) => this.resolveProjectKeyForDirectory(directory)
    })
  }

  private buildScope(
    bot: Bot,
    input: ResolvedScopeInput,
    projectInfo: { projectKey?: string; projectName?: string; repoRoot?: string },
    sessionRole: MemorySessionRole,
    permissions: MemoryScopePermissions
  ): ResolvedBotScope['ctx'] {
    const actorId = input.actorId?.trim() || this.deps.defaultActorId?.()?.trim() || 'owner'
    const lineageRootId = input.lineageRootId?.trim() || input.sessionId
    return {
      botId: bot.id,
      botName: bot.name,
      actorId,
      ...(projectInfo.projectKey ? { projectKey: projectInfo.projectKey } : {}),
      ...(projectInfo.projectName ? { projectName: projectInfo.projectName } : {}),
      ...(projectInfo.repoRoot ? { repoRoot: projectInfo.repoRoot } : {}),
      sessionId: input.sessionId,
      lineageRootId,
      sessionRole,
      permissions: { ...permissions }
    }
  }
}
