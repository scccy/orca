import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import type { Bot } from '../../shared/bot-types'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type {
  MemoryScopeContext,
  MemoryScopePermissions,
  MemorySessionRole
} from '../../shared/memory-providers/memory-provider-schemas'
import type { Project } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import {
  activeBotOwner,
  defaultResolveGitCommonDir,
  lookupBotInOrchestrationDb,
  resolveProjectIdentityForScope
} from './scope-project-identity'

export const MEMORY_ROLE_PERMISSIONS: Record<MemorySessionRole, MemoryScopePermissions> = {
  'bot-chat': {
    botPrivate: 'rw',
    botProject: 'rw',
    projectShared: 'rw',
    sessionScratch: 'rw'
  },
  'worker-dispatch': {
    botPrivate: 'none',
    botProject: 'ro',
    projectShared: 'ro',
    sessionScratch: 'rw'
  },
  'look-around': {
    botPrivate: 'ro',
    botProject: 'ro',
    projectShared: 'ro',
    sessionScratch: 'none'
  },
  'tidy-up': {
    botPrivate: 'rw',
    botProject: 'rw',
    projectShared: 'ro',
    sessionScratch: 'none'
  }
}

export type ScopeResolverSessionInput = {
  sessionId: string
  lineageRootId?: string
  workspaceId?: string
  launchDirectory?: string
  sessionRole?: MemorySessionRole
  actorId?: string
}

type ResolvedScopeInput = ScopeResolverSessionInput & { workspaceId: string }

export type ScopeResolverDeps = {
  bots: () => readonly Bot[]
  getRepo?: (repoId: string) => Pick<Repo, 'id' | 'displayName' | 'path'> | undefined
  getProjects?: () => readonly Pick<Project, 'id' | 'displayName' | 'members' | 'sourceRepoIds'>[]
  getWorktreeMeta?: (workspaceId: string) => Pick<WorktreeMeta, 'botOwner'> | undefined
  getFolderWorkspace?: (
    workspaceId: string
  ) => Pick<FolderWorkspace, 'id' | 'botOwner' | 'folderPath'> | undefined
  getSessionRecord?: (sessionId: string) =>
    | {
        location: { workspaceId: string }
        lineageRootId?: string
        forkedFrom?: { sessionId: string }
      }
    | null
    | undefined
  getOrchestrationDb?: () => OrchestrationDbConnection | null
  resolveWorktreePath?: (workspaceId: string) => string | null | undefined
  resolveGitCommonDir?: (directory: string) => Promise<string | null>
  resolveRealPath?: (directory: string) => Promise<string>
  defaultActorId?: () => string | null | undefined
}

export type ResolvedBotScope = {
  bot: Bot
  ctx: MemoryScopeContext
}

async function safeRealpath(
  directory: string,
  resolveRealPath: (dir: string) => Promise<string>
): Promise<string> {
  try {
    return await resolveRealPath(directory)
  } catch {
    return directory
  }
}

export function hashGitCommonDirProjectKey(canonicalCommonDir: string): string {
  return createHash('sha256').update(canonicalCommonDir).digest('hex').slice(0, 16)
}

function configured(bot: Bot): boolean {
  return Boolean(bot.externalMemory?.on && bot.externalMemory.providerId)
}

/** All runtime hooks partition a fork by the same root, including nested forks. */
function memoryLineageRoot(
  sessionId: string,
  parent: string | undefined,
  read: ScopeResolverDeps['getSessionRecord']
): string {
  if (!parent) {
    return sessionId
  }
  const seen = new Set([sessionId])
  let current = parent
  while (!seen.has(current)) {
    seen.add(current)
    const record = read?.(current)
    const next = record?.lineageRootId ?? record?.forkedFrom?.sessionId
    if (!next || next === current) {
      return current
    }
    current = next
  }
  // Broken ancestry: never loop or merge unrelated sessions.
  return sessionId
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
    let bot: Bot | null = directBot
    let sessionRole: MemorySessionRole = resolvedInput.sessionRole ?? 'bot-chat'

    if (!bot) {
      const workerBot = this.resolveWorkerInitiatingBot(resolvedInput, bots, lookup)
      if (!workerBot) {
        return null
      }
      bot = workerBot
      sessionRole = resolvedInput.sessionRole ?? 'worker-dispatch'
    }

    // Inspection RPCs also preview unconfigured bots. Runtime hooks must skip project I/O.
    if (purpose !== 'inspect' && !configured(bot)) {
      return null
    }
    if (purpose === 'recall' && bot.externalMemory?.autoInjectMode === 'manual') {
      return null
    }

    const projectInfo = await resolveProjectIdentityForScope(
      bot,
      resolvedInput,
      directBot !== null,
      {
        getProjects: this.deps.getProjects,
        getRepo: this.deps.getRepo,
        getFolderWorkspace: this.deps.getFolderWorkspace,
        resolveWorktreePath: this.deps.resolveWorktreePath,
        resolveProjectKeyForDirectory: (directory, fallbackProjectId) =>
          this.resolveProjectKeyForDirectory(directory, fallbackProjectId)
      }
    )
    const actorId = resolvedInput.actorId?.trim() || this.deps.defaultActorId?.()?.trim() || 'owner'
    const lineageRootId = resolvedInput.lineageRootId?.trim() || resolvedInput.sessionId

    return {
      bot,
      ctx: {
        botId: bot.id,
        botName: bot.name,
        actorId,
        ...(projectInfo.projectKey ? { projectKey: projectInfo.projectKey } : {}),
        ...(projectInfo.projectName ? { projectName: projectInfo.projectName } : {}),
        ...(projectInfo.repoRoot ? { repoRoot: projectInfo.repoRoot } : {}),
        sessionId: resolvedInput.sessionId,
        lineageRootId,
        sessionRole,
        permissions: { ...MEMORY_ROLE_PERMISSIONS[sessionRole] }
      }
    }
  }

  /** Computes canonical projectKey for an explicit directory (used by project KB sync and tests). */
  async resolveProjectKeyForDirectory(
    directory: string,
    fallbackProjectId?: string
  ): Promise<{ projectKey: string; repoRoot: string }> {
    const resolveGit = this.deps.resolveGitCommonDir ?? defaultResolveGitCommonDir
    const resolveReal = this.deps.resolveRealPath ?? ((dir: string) => realpath(dir))
    const realDir = await safeRealpath(directory, resolveReal)
    const commonDir = await resolveGit(realDir)
    if (commonDir) {
      const canonicalCommonDir = await safeRealpath(commonDir, resolveReal)
      return {
        projectKey: hashGitCommonDirProjectKey(canonicalCommonDir),
        repoRoot: realDir
      }
    }
    return {
      projectKey: fallbackProjectId ?? realDir,
      repoRoot: realDir
    }
  }

  private resolveWorkerInitiatingBot(
    input: ResolvedScopeInput,
    bots: readonly Bot[],
    lookup: ReturnType<typeof createBotLookupIndex>
  ): Bot | null {
    const db = this.deps.getOrchestrationDb?.() ?? null
    if (db) {
      const botFromDb = lookupBotInOrchestrationDb(
        db,
        input,
        bots,
        lookup,
        this.deps.getSessionRecord
      )
      if (botFromDb) {
        return botFromDb
      }
    }
    const metaOwner = this.deps.getWorktreeMeta?.(input.workspaceId)?.botOwner
    const folderOwner = this.deps.getFolderWorkspace?.(input.workspaceId)?.botOwner
    const owner = activeBotOwner(metaOwner) ?? activeBotOwner(folderOwner)
    if (owner) {
      const matched = bots.find((candidate) => candidate.id === owner.botId)
      if (matched) {
        return matched
      }
    }
    return null
  }
}
