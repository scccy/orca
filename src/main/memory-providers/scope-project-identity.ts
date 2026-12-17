import { realpath } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import type { Bot } from '../../shared/bot-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { Project } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { WorkspaceBotOwner } from '../../shared/worktree/types'
import { resolveSelectedLocalCommand } from '../ipc/command-path/command-path-resolver'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'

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
    getRepo?: (repoId: string) => Pick<Repo, 'id' | 'displayName' | 'path'> | undefined
    getFolderWorkspace?: (
      workspaceId: string
    ) => Pick<FolderWorkspace, 'id' | 'botOwner' | 'folderPath'> | undefined
    resolveWorktreePath?: (workspaceId: string) => string | null | undefined
    resolveProjectKeyForDirectory: (
      directory: string,
      fallbackProjectId?: string
    ) => Promise<{ projectKey: string; repoRoot: string }>
  }
): Promise<{ projectKey?: string; projectName?: string; repoRoot?: string }> {
  const boundProject = bot.projectId
    ? deps.getProjects?.().find((project) => project.id === bot.projectId)
    : undefined
  const parsedWorkspace = parseWorkspaceKey(input.workspaceId)
  const folderId = parsedWorkspace?.type === 'folder' ? parsedWorkspace.folderWorkspaceId : null
  const worktreeId =
    parsedWorkspace?.type === 'worktree' ? parsedWorkspace.worktreeId : input.workspaceId
  const workspaceDir =
    (!isBotHome ? input.launchDirectory : undefined) ??
    (!isBotHome ? deps.resolveWorktreePath?.(worktreeId) : undefined) ??
    (!isBotHome && folderId ? deps.getFolderWorkspace?.(folderId)?.folderPath : undefined)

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
    const repoId = worktreeId.includes('::') ? worktreeId.slice(0, worktreeId.indexOf('::')) : null
    const repo = repoId ? deps.getRepo?.(repoId) : undefined
    repoName = repo?.displayName
  }

  if (targetDir) {
    const resolved = await deps.resolveProjectKeyForDirectory(targetDir, boundProject?.id)
    const projectName = boundProject?.displayName ?? repoName
    return {
      projectKey: resolved.projectKey,
      ...(projectName ? { projectName } : {}),
      repoRoot: resolved.repoRoot
    }
  }

  if (boundProject) {
    return {
      projectKey: boundProject.id,
      projectName: boundProject.displayName
    }
  }

  if (input.launchDirectory) {
    const resolved = await deps.resolveProjectKeyForDirectory(input.launchDirectory)
    return { projectKey: resolved.projectKey, repoRoot: resolved.repoRoot }
  }

  return {}
}
