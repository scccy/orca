import { realpath } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import type { Bot } from '../../shared/bot-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { Project } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { splitWorktreeId } from '../../shared/worktree/id'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { WorkspaceBotOwner } from '../../shared/worktree/types'
import { areWorktreePathsEqual } from '../git/worktrees/catalog/worktree-path-comparison'
import { resolveSelectedLocalCommand } from '../ipc/command-path/command-path-resolver'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'

export type WorktreeGitInfo = {
  isMainWorktree?: boolean
  branch?: string
}

const GIT_WORKTREE_INFO_TTL_MS = 5_000
const gitWorktreeInfoCache = new Map<string, { expiresAt: number; value: WorktreeGitInfo | null }>()

export async function defaultResolveGitWorktreeInfo(
  directory: string
): Promise<WorktreeGitInfo | null> {
  const cached = gitWorktreeInfoCache.get(directory)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }
  try {
    const program = await resolveSelectedLocalCommand('git', { cwd: directory }).catch(() => 'git')
    const result = await runProcess({
      program,
      args: [
        '-C',
        directory,
        'rev-parse',
        '--abbrev-ref',
        'HEAD',
        '--path-format=absolute',
        '--git-dir',
        '--git-common-dir'
      ],
      timeoutMs: 1_500,
      maxOutputBytes: 64 * 1024
    })
    if (result.code !== 0 || result.timedOut) {
      gitWorktreeInfoCache.set(directory, {
        expiresAt: Date.now() + GIT_WORKTREE_INFO_TTL_MS,
        value: null
      })
      return null
    }
    const lines = result.stdout
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && !entry.startsWith('-'))
    if (lines.length < 3) {
      gitWorktreeInfoCache.set(directory, {
        expiresAt: Date.now() + GIT_WORKTREE_INFO_TTL_MS,
        value: null
      })
      return null
    }
    const [branchLine, gitDirLine, commonDirLine] = lines
    const [gitDir, commonDir] = await Promise.all([
      realpath(gitDirLine).catch(() => gitDirLine),
      realpath(commonDirLine).catch(() => commonDirLine)
    ])
    const value: WorktreeGitInfo = {
      isMainWorktree: gitDir === commonDir,
      ...(branchLine && branchLine !== 'HEAD' ? { branch: branchLine } : {})
    }
    gitWorktreeInfoCache.set(directory, { expiresAt: Date.now() + GIT_WORKTREE_INFO_TTL_MS, value })
    return value
  } catch {
    gitWorktreeInfoCache.set(directory, {
      expiresAt: Date.now() + GIT_WORKTREE_INFO_TTL_MS,
      value: null
    })
    return null
  }
}

export async function defaultResolveGitCommonDir(directory: string): Promise<string | null> {
  try {
    const program = await resolveSelectedLocalCommand('git', { cwd: directory }).catch(() => 'git')
    const result = await runProcess({
      program,
      args: ['-C', directory, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      timeoutMs: 2_500,
      maxOutputBytes: 64 * 1024
    })
    if (result.code !== 0 || result.timedOut) {
      return null
    }
    const line = result.stdout
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .findLast((entry) => entry.length > 0 && !entry.startsWith('-'))
    if (!line) {
      return null
    }
    return await realpath(line).catch(() => line)
  } catch {
    return null
  }
}

export function activeBotOwner(owner: WorkspaceBotOwner | undefined): WorkspaceBotOwner | null {
  return owner && !owner.released ? owner : null
}

export function hasOrchestratedWorkerSession(
  db: OrchestrationDbConnection,
  input: { sessionId: string; lineageRootId?: string }
): boolean {
  const candidateSessions = [input.sessionId, input.lineageRootId].filter(
    (value): value is string => Boolean(value)
  )
  if (candidateSessions.length === 0) {
    return false
  }
  try {
    return (
      db.db
        .prepare(
          `SELECT 1 FROM dispatch_contexts
            WHERE assignee_orca_session_id IN (SELECT value FROM json_each(?))
            LIMIT 1`
        )
        .get(JSON.stringify(candidateSessions)) !== undefined
    )
  } catch {
    return false
  }
}

export async function resolveProjectIdentityForScope(
  bot: Bot,
  input: { workspaceId: string; launchDirectory?: string },
  isBotHome: boolean,
  deps: {
    getProjects?: () => readonly Pick<Project, 'id' | 'displayName' | 'members' | 'sourceRepoIds'>[]
    getRepo?: (
      repoId: string
    ) => (Pick<Repo, 'id' | 'displayName' | 'path'> & { kind?: Repo['kind'] }) | undefined
    getFolderWorkspace?: (
      workspaceId: string
    ) => Pick<FolderWorkspace, 'id' | 'botOwner' | 'folderPath'> | undefined
    resolveWorktreePath?: (workspaceId: string) => string | null | undefined
    getWorktreeGitInfo?: (workspaceId: string) => WorktreeGitInfo | null | undefined
    resolveGitWorktreeInfo?: (directory: string) => Promise<WorktreeGitInfo | null>
    resolveProjectKeyForDirectory: (
      directory: string,
      fallbackProjectId?: string
    ) => Promise<{ projectKey: string; repoRoot: string }>
  }
): Promise<{
  projectKey?: string
  projectName?: string
  repoRoot?: string
  worktreeId?: string
  isMainWorktree?: boolean
  branch?: string
}> {
  const boundProject = bot.projectId
    ? deps.getProjects?.().find((project) => project.id === bot.projectId)
    : undefined
  const parsedWorkspace = parseWorkspaceKey(input.workspaceId)
  const folderId = parsedWorkspace?.type === 'folder' ? parsedWorkspace.folderWorkspaceId : null
  const worktreeId =
    parsedWorkspace?.type === 'worktree' ? parsedWorkspace.worktreeId : input.workspaceId
  const folderWorkspace = folderId ? deps.getFolderWorkspace?.(folderId) : undefined
  const workspaceFolder = folderId
    ? folderWorkspace
    : !isBotHome
      ? deps.getFolderWorkspace?.(input.workspaceId)
      : undefined
  const workspaceDir =
    (!isBotHome ? input.launchDirectory : undefined) ??
    (!isBotHome ? deps.resolveWorktreePath?.(worktreeId) : undefined) ??
    (!isBotHome && folderId ? folderWorkspace?.folderPath : undefined)

  const repoId = worktreeId.includes('::') ? worktreeId.slice(0, worktreeId.indexOf('::')) : null
  const worktreeRepo = repoId ? deps.getRepo?.(repoId) : undefined
  const splitWorktree = splitWorktreeId(worktreeId)
  const isWorktreeTarget =
    !isBotHome &&
    !workspaceFolder &&
    worktreeRepo?.kind !== 'folder' &&
    Boolean(worktreeId) &&
    (parsedWorkspace?.type === 'worktree' || splitWorktree !== null)
  let worktreeFields: {
    worktreeId?: string
    isMainWorktree?: boolean
    branch?: string
  } = {}
  if (isWorktreeTarget) {
    const cachedGitInfo = deps.getWorktreeGitInfo?.(worktreeId)
    let isMainWorktree =
      cachedGitInfo?.isMainWorktree ??
      (splitWorktree && worktreeRepo
        ? areWorktreePathsEqual(splitWorktree.worktreePath, worktreeRepo.path)
        : undefined)
    let branch = cachedGitInfo?.branch
    if (
      (isMainWorktree === undefined || !branch) &&
      (workspaceDir || splitWorktree?.worktreePath)
    ) {
      const inspect = deps.resolveGitWorktreeInfo ?? defaultResolveGitWorktreeInfo
      const gitInfo = await inspect(workspaceDir ?? splitWorktree?.worktreePath ?? '').catch(
        () => null
      )
      if (gitInfo) {
        isMainWorktree = isMainWorktree ?? gitInfo.isMainWorktree
        branch = branch ?? gitInfo.branch
      }
    }
    worktreeFields = {
      worktreeId,
      ...(isMainWorktree !== undefined ? { isMainWorktree } : {}),
      ...(branch ? { branch } : {})
    }
  }

  let targetDir = workspaceDir ?? undefined
  let repoName: string | undefined
  if (!targetDir && boundProject) {
    const firstMember = boundProject.members?.[0]
    const primaryRepoId = firstMember?.repoId ?? boundProject.sourceRepoIds?.[0]
    const repo = primaryRepoId ? deps.getRepo?.(primaryRepoId) : undefined
    if (repo) {
      targetDir = repo.path
      repoName = repo.displayName
    } else if (firstMember?.sourcePath) {
      targetDir = firstMember.sourcePath
      repoName = firstMember.displayName
    }
  } else if (!isBotHome && worktreeId) {
    const repo = repoId ? deps.getRepo?.(repoId) : undefined
    repoName = repo?.displayName
  }

  if (targetDir) {
    const resolved = await deps.resolveProjectKeyForDirectory(targetDir, boundProject?.id)
    const projectName = boundProject?.displayName ?? repoName
    return {
      projectKey: resolved.projectKey,
      ...(projectName ? { projectName } : {}),
      repoRoot: resolved.repoRoot,
      ...worktreeFields
    }
  }

  if (boundProject) {
    return {
      projectKey: boundProject.id,
      projectName: boundProject.displayName,
      ...worktreeFields
    }
  }

  if (input.launchDirectory) {
    const resolved = await deps.resolveProjectKeyForDirectory(input.launchDirectory)
    return { projectKey: resolved.projectKey, repoRoot: resolved.repoRoot, ...worktreeFields }
  }

  return { ...worktreeFields }
}
