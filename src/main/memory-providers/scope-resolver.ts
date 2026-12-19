import type {
  MemoryScopePermissions,
  MemorySessionRole
} from '../../shared/memory-providers/memory-provider-schemas'
import { resolveProjectIdentityForScope } from './scope-project-identity'
import {
  configured,
  resolveProjectKeyForDirectory,
  type ResolvedBotScope,
  type ResolvedScopeInput,
  type ScopeResolverDeps,
  type ScopeResolverSessionInput
} from './memory-scope-resolution'
import { buildScopeContext } from './scope-context-builder'
import {
  resolveBoundScope,
  resolveUnboundScope,
  type ScopeResolutionPathsDeps
} from './scope-resolution-paths'
import type { Bot } from '../../shared/bot-types'

export {
  hashGitCommonDirProjectKey,
  MEMORY_ROLE_PERMISSIONS,
  type ResolvedBotScope,
  type ScopeResolverDeps,
  type ScopeResolverSessionInput
} from './memory-scope-resolution'

export class ScopeResolver {
  private readonly projectKeyInFlight = new Map<
    string,
    Promise<{ projectKey: string; repoRoot: string }>
  >()

  constructor(private readonly deps: ScopeResolverDeps) {}

  hasExternalMemory(): boolean {
    return this.deps.bots().some(configured)
  }

  async resolve(
    input: ScopeResolverSessionInput,
    purpose: 'inspect' | 'runtime' | 'recall' = 'inspect',
    options?: { allowSettledBinding?: boolean }
  ): Promise<ResolvedBotScope | null> {
    const bots = this.deps.bots()
    if (bots.length === 0 || (purpose !== 'inspect' && !bots.some(configured))) {
      return null
    }
    const scopeProjectKeys = new Map<string, Promise<{ projectKey: string; repoRoot: string }>>()
    const resolveKey = (directory: string): Promise<{ projectKey: string; repoRoot: string }> => {
      const cached = scopeProjectKeys.get(directory)
      if (cached) {
        return cached
      }
      const pending = resolveProjectKeyForDirectory(this.deps, directory)
      scopeProjectKeys.set(directory, pending)
      const clear = (): void => {
        if (scopeProjectKeys.get(directory) === pending) {
          scopeProjectKeys.delete(directory)
        }
      }
      void pending.then(undefined, clear)
      return pending
    }
    const sessionRecord = this.deps.getSessionRecord?.(input.sessionId)
    const binding = this.deps.getWorkerMemoryBinding?.(
      input.sessionId,
      input.lineageRootId ?? sessionRecord?.lineageRootId
    )
    const paths = this.paths()
    if (binding) {
      return resolveBoundScope(
        paths,
        binding,
        input,
        purpose,
        bots,
        sessionRecord,
        resolveKey,
        options
      )
    }
    return resolveUnboundScope(paths, input, purpose, bots, sessionRecord, resolveKey)
  }

  /** Computes canonical projectKey for an explicit directory (used by project KB sync and tests). */
  async resolveProjectKeyForDirectory(
    directory: string,
    fallbackProjectId?: string
  ): Promise<{ projectKey: string; repoRoot: string }> {
    const cacheKey = `${directory}\0${fallbackProjectId ?? ''}`
    const pendingInFlight = this.projectKeyInFlight.get(cacheKey)
    if (pendingInFlight) {
      return pendingInFlight
    }
    const pending = resolveProjectKeyForDirectory(this.deps, directory, fallbackProjectId)
    this.projectKeyInFlight.set(cacheKey, pending)
    const clear = (): void => {
      if (this.projectKeyInFlight.get(cacheKey) === pending) {
        this.projectKeyInFlight.delete(cacheKey)
      }
    }
    void pending.then(clear, clear)
    return pending
  }

  private paths(): ScopeResolutionPathsDeps {
    return {
      deps: this.deps,
      projectIdentity: (bot, input, isBotHome, resolveKey) =>
        this.projectIdentity(bot, input, isBotHome, resolveKey),
      buildScope: (bot, input, projectInfo, sessionRole, permissions, identity) =>
        this.buildScope(bot, input, projectInfo, sessionRole, permissions, identity)
    }
  }

  private async projectIdentity(
    bot: Bot,
    input: ResolvedScopeInput,
    isBotHome: boolean,
    resolveKey: (directory: string) => Promise<{ projectKey: string; repoRoot: string }>
  ) {
    return resolveProjectIdentityForScope(bot, input, isBotHome, {
      getProjects: this.deps.getProjects,
      getRepo: this.deps.getRepo,
      getFolderWorkspace: this.deps.getFolderWorkspace,
      resolveWorktreePath: this.deps.resolveWorktreePath,
      getWorktreeGitInfo: this.deps.getWorktreeGitInfo,
      resolveGitWorktreeInfo: this.deps.resolveGitWorktreeInfo,
      resolveProjectKeyForDirectory: resolveKey
    })
  }

  private buildScope(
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
    identity: Parameters<typeof buildScopeContext>[0]['identity'] = {}
  ): ResolvedBotScope['ctx'] {
    return buildScopeContext({
      bot,
      session: {
        sessionId: input.sessionId,
        ...(input.lineageRootId ? { lineageRootId: input.lineageRootId } : {}),
        ...(input.actorId ? { actorId: input.actorId } : {})
      },
      projectInfo,
      sessionRole,
      permissions,
      identity,
      ...(this.deps.defaultActorId ? { defaultActorId: this.deps.defaultActorId } : {})
    })
  }
}
