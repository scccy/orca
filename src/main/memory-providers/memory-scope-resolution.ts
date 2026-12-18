import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import type { Bot } from '../../shared/bot-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type {
  MemoryScopeContext,
  MemoryScopePermissions,
  MemorySessionRole
} from '../../shared/memory-providers/memory-provider-schemas'
import type { Project } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import { resolveDispatchBotIdFor } from './memory-provider-bot-identity'
import { activeBotOwner, defaultResolveGitCommonDir } from './scope-project-identity'
import type { WorkerMemoryBinding } from './worker-memory-bindings'

export const MEMORY_ROLE_PERMISSIONS: Record<MemorySessionRole, MemoryScopePermissions> = {
  'bot-chat': {
    botPrivate: 'rw',
    botProject: 'rw',
    projectShared: 'ro',
    sessionScratch: 'rw'
  },
  'worker-dispatch': {
    botPrivate: 'rw',
    botProject: 'rw',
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

export type ResolvedScopeInput = ScopeResolverSessionInput & { workspaceId: string }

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
  getWorkerMemoryBinding?: (
    sessionId: string,
    lineageRootId?: string
  ) => WorkerMemoryBinding | undefined
  resolveProjectLink?: (bot: Bot, projectKey: string) => Promise<'ro' | 'rw' | null>
}

export type ResolvedBotScope = {
  bot: Bot
  ctx: MemoryScopeContext
  bindingInstanceId?: string
}

export async function safeRealpath(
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

export function configured(bot: Bot): boolean {
  return Boolean(bot.externalMemory?.on && bot.externalMemory.providerId)
}

/** All runtime hooks partition a fork by the same root, including nested forks. */
export function memoryLineageRoot(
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

export async function resolveProjectKeyForDirectory(
  deps: Pick<ScopeResolverDeps, 'resolveGitCommonDir' | 'resolveRealPath'>,
  directory: string,
  fallbackProjectId?: string
): Promise<{ projectKey: string; repoRoot: string }> {
  const resolveGit = deps.resolveGitCommonDir ?? defaultResolveGitCommonDir
  const resolveReal = deps.resolveRealPath ?? ((dir: string) => realpath(dir))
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

export async function botOwnProjectKeys(
  deps: ScopeResolverDeps,
  bot: Bot,
  resolveKey?: (directory: string) => Promise<{ projectKey: string; repoRoot: string }>
): Promise<Set<string>> {
  const ownKeys = new Set<string>()
  if (bot.projectId) {
    ownKeys.add(bot.projectId)
    const project = deps.getProjects?.().find((candidate) => candidate.id === bot.projectId)
    const repoId = project?.members?.[0]?.repoId ?? project?.sourceRepoIds?.[0]
    const repo = repoId ? deps.getRepo?.(repoId) : undefined
    if (repo?.path) {
      try {
        const resolved = resolveKey
          ? await resolveKey(repo.path)
          : await resolveProjectKeyForDirectory(deps, repo.path)
        ownKeys.add(resolved.projectKey)
      } catch {
        // Unreadable project repo still keeps the explicit project id binding.
      }
    }
  }
  return ownKeys
}

export async function hasVerifiedProjectLink(
  deps: ScopeResolverDeps,
  bot: Bot,
  projectKey: string | undefined
): Promise<boolean> {
  if (!projectKey || !deps.resolveProjectLink) {
    return false
  }
  try {
    const link = await deps.resolveProjectLink(bot, projectKey)
    return link === 'ro' || link === 'rw'
  } catch {
    return false
  }
}

export async function roleProjectLinkPermissions(
  deps: ScopeResolverDeps,
  bot: Bot,
  projectKey: string | undefined,
  permissions: MemoryScopePermissions,
  resolveKey?: (directory: string) => Promise<{ projectKey: string; repoRoot: string }>
): Promise<MemoryScopePermissions> {
  const linkedKeys = new Set(bot.externalMemory?.linkedProjectKeys ?? [])
  const ownKeys = await botOwnProjectKeys(deps, bot, resolveKey)
  const ownMatch = Boolean(projectKey && ownKeys.has(projectKey))
  const linkedMatch = Boolean(projectKey && linkedKeys.has(projectKey))
  const projectLinked =
    (ownMatch || linkedMatch) && (await hasVerifiedProjectLink(deps, bot, projectKey))
  return {
    ...permissions,
    botProject: ownMatch && projectLinked ? permissions.botProject : 'none',
    projectShared: projectLinked ? permissions.projectShared : 'none'
  }
}

export async function workerDispatchPermissions(
  deps: ScopeResolverDeps,
  bot: Bot,
  projectKey: string | undefined,
  resolveKey?: (directory: string) => Promise<{ projectKey: string; repoRoot: string }>
): Promise<MemoryScopePermissions | null> {
  const linkedKeys = new Set(bot.externalMemory?.linkedProjectKeys ?? [])
  const ownKeys = await botOwnProjectKeys(deps, bot, resolveKey)
  const ownMatch = Boolean(projectKey && ownKeys.has(projectKey))
  const linkedMatch = Boolean(projectKey && linkedKeys.has(projectKey))
  const projectLinked =
    (ownMatch || linkedMatch) && (await hasVerifiedProjectLink(deps, bot, projectKey))
  const role = MEMORY_ROLE_PERMISSIONS['worker-dispatch']
  return {
    // A linked-only project session points at the shared KB bank, which stays read-only.
    botPrivate: linkedMatch && !ownMatch ? 'none' : role.botPrivate,
    botProject: ownMatch && projectLinked ? role.botProject : 'none',
    projectShared: projectLinked ? role.projectShared : 'none',
    sessionScratch: role.sessionScratch
  }
}

export function lookupTrustedWorkerBot(
  deps: ScopeResolverDeps,
  input: ResolvedScopeInput,
  bots: readonly Bot[]
): Bot | null {
  const db = deps.getOrchestrationDb?.() ?? null
  if (!db) {
    return null
  }
  const candidateSessions = [input.sessionId, input.lineageRootId].filter(
    (value): value is string => Boolean(value)
  )
  if (candidateSessions.length === 0) {
    return null
  }
  let dispatchIds: string[] = []
  try {
    dispatchIds = db.db
      .prepare(
        `SELECT id FROM dispatch_contexts
            WHERE assignee_orca_session_id IN (SELECT value FROM json_each(?))
            ORDER BY created_at DESC
            LIMIT 5`
      )
      .all(JSON.stringify(candidateSessions))
      .map((row) =>
        row !== null && typeof row === 'object' && 'id' in row && typeof row.id === 'string'
          ? row.id
          : null
      )
      .filter((id): id is string => id !== null)
  } catch {
    return null
  }
  for (const dispatchId of dispatchIds) {
    const botId = resolveDispatchBotIdFor(deps, dispatchId)
    const bot = botId ? bots.find((candidate) => candidate.id === botId) : null
    if (bot) {
      return bot
    }
  }
  return null
}

export function workspaceOwnerBot(
  deps: ScopeResolverDeps,
  input: ResolvedScopeInput,
  bots: readonly Bot[]
): Bot | null {
  const metaOwner = deps.getWorktreeMeta?.(input.workspaceId)?.botOwner
  const folderOwner = deps.getFolderWorkspace?.(input.workspaceId)?.botOwner
  const owner = activeBotOwner(metaOwner) ?? activeBotOwner(folderOwner)
  if (!owner) {
    return null
  }
  return bots.find((candidate) => candidate.id === owner.botId) ?? null
}

export function resolveWorkerInitiatingBot(
  deps: ScopeResolverDeps,
  input: ResolvedScopeInput,
  bots: readonly Bot[],
  options?: { allowWorkspaceFallback?: boolean }
): Bot | null {
  const trusted = lookupTrustedWorkerBot(deps, input, bots)
  if (trusted) {
    return trusted
  }
  if (options?.allowWorkspaceFallback === false) {
    return null
  }
  return workspaceOwnerBot(deps, input, bots)
}
