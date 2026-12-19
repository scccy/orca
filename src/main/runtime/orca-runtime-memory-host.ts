import { worktreeIdentityKey } from '../../shared/worktree/id'
import type { RuntimeResolvedWorktreeCache } from './workspaces/catalog/runtime-resolved-worktree-cache'
import type { WorktreeGitInfo } from '../memory-providers/scope-project-identity'

type TerminalIncarnationHost = {
  getTerminalProcessIncarnation?: (terminalHandle: string) => string | null
}

function isTerminalIncarnationHost(value: object): value is TerminalIncarnationHost {
  return 'getTerminalProcessIncarnation' in value
}

export function memoryProviderTerminalIncarnation(runtime: object, handle: string): string | null {
  if (!isTerminalIncarnationHost(runtime)) {
    return null
  }
  return runtime.getTerminalProcessIncarnation?.(handle) ?? null
}

export function worktreeGitInfo(
  cache: RuntimeResolvedWorktreeCache,
  workspaceId: string
): WorktreeGitInfo | undefined {
  const snapshot = cache.peek()
  if (!snapshot) {
    return undefined
  }
  const match =
    cache.matchById(snapshot.worktrees, workspaceId)?.[0] ??
    snapshot.worktrees.find(
      (entry) => worktreeIdentityKey(entry.id) === worktreeIdentityKey(workspaceId)
    )
  if (!match) {
    return undefined
  }
  return {
    isMainWorktree: match.git.isMainWorktree,
    ...(match.git.branch ? { branch: match.git.branch } : {})
  }
}
