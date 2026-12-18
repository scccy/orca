import { expect, it } from 'vitest'
import type { MemoryScopePermissions } from '../../shared/memory-providers/memory-provider-schemas'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { resolveDispatchAccess, type DispatchAccessDeps } from './memory-dispatch-access'
import { DispatchMemoryBindings } from './memory-dispatch-bindings'
import type { S08Harness } from './worker-memory-s08-fixtures'

type Expected = MemoryScopePermissions | 'reject'

export function registerS08DispatchPermissionCases(
  harness: (options?: { defaultActorId?: string }) => Promise<S08Harness>
): void {
  it('S08/T02-AC03 intersects main Bot and user verifier permissions with the original snapshot upper bound for asymmetric values', async () => {
    const value = await harness()
    const projectKey = (
      await value.service.scopeResolver.resolveProjectKeyForDirectory(value.sharedDir)
    ).projectKey
    value.db.exec(`
        INSERT INTO runs VALUES ('run-perm', 'chat-bot-a');
        INSERT INTO dispatch_contexts VALUES
          ('perm-ro', 'run-perm', 'chat-bot-a', 'perm-worker-ro', 10, 'completed'),
          ('perm-botproject-ro', 'run-perm', 'chat-bot-a', 'perm-worker-bpr', 11, 'completed'),
          ('perm-private-none', 'run-perm', 'chat-bot-a', 'perm-worker-pn', 12, 'completed'),
          ('perm-shared-none', 'run-perm', 'chat-bot-a', 'perm-worker-sn', 13, 'completed'),
          ('perm-botproject-none', 'run-perm', 'chat-bot-a', 'perm-worker-bn', 14, 'completed');
        INSERT INTO worker_dispatches VALUES
          ('perm-ro', 'W1', 10),
          ('perm-botproject-ro', 'W1', 11),
          ('perm-private-none', 'W1', 12),
          ('perm-shared-none', 'W1', 13),
          ('perm-botproject-none', 'W1', 14);
      `)
    const bindings = new DispatchMemoryBindings()
    const deps: DispatchAccessDeps = {
      bots: () => value.bots,
      getOrchestrationDb: () => ({ db: value.db }),
      getProjects: () => [
        {
          id: 'proj-a',
          displayName: 'Alpha',
          members: [{ id: 'member-a', displayName: 'Alpha', kind: 'git', repoId: 'repo-a' }],
          sourceRepoIds: ['repo-a']
        }
      ],
      getRepo: (repoId) =>
        repoId === 'repo-a'
          ? { id: 'repo-a', displayName: 'Alpha', path: value.sharedDir }
          : undefined,
      getSessionRecord: (sessionId) =>
        sessionId === 'chat-bot-a'
          ? { location: { workspaceId: folderWorkspaceKey('ws-alpha') } }
          : undefined,
      resolveProjectLink: async () => 'rw',
      getDispatchBinding: (dispatchId) => bindings.get(dispatchId),
      getWorkerMemoryBinding: () => undefined
    }
    const recordBinding = (dispatchId: string, permissions: MemoryScopePermissions): void => {
      bindings.record({
        dispatchId,
        runId: 'run-perm',
        botId: 'bot-a',
        worktreeId: 'W1',
        projectKey,
        permissions,
        providerId: 'fake-mem',
        botConfig: { bank_id: 'bank-bot-a' },
        upstream: { transport: 'http', url: 'http://127.0.0.1:9/mcp', headers: {} }
      })
    }
    const cases: {
      dispatchId: string
      snapshot: MemoryScopePermissions
      bot: Expected
      user: Expected
    }[] = [
      {
        dispatchId: 'perm-ro',
        snapshot: { botPrivate: 'ro', botProject: 'ro', projectShared: 'ro', sessionScratch: 'rw' },
        bot: { botPrivate: 'ro', botProject: 'ro', projectShared: 'ro', sessionScratch: 'none' },
        user: {
          botPrivate: 'none',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      },
      {
        dispatchId: 'perm-botproject-ro',
        snapshot: { botPrivate: 'rw', botProject: 'ro', projectShared: 'ro', sessionScratch: 'rw' },
        bot: { botPrivate: 'rw', botProject: 'ro', projectShared: 'ro', sessionScratch: 'none' },
        user: {
          botPrivate: 'none',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      },
      {
        dispatchId: 'perm-private-none',
        snapshot: {
          botPrivate: 'none',
          botProject: 'rw',
          projectShared: 'ro',
          sessionScratch: 'rw'
        },
        bot: { botPrivate: 'none', botProject: 'rw', projectShared: 'ro', sessionScratch: 'none' },
        user: {
          botPrivate: 'none',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      },
      {
        dispatchId: 'perm-shared-none',
        snapshot: {
          botPrivate: 'rw',
          botProject: 'rw',
          projectShared: 'none',
          sessionScratch: 'rw'
        },
        bot: { botPrivate: 'rw', botProject: 'rw', projectShared: 'none', sessionScratch: 'none' },
        user: 'reject'
      },
      {
        dispatchId: 'perm-botproject-none',
        snapshot: {
          botPrivate: 'ro',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'rw'
        },
        bot: 'reject',
        user: {
          botPrivate: 'none',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    ]
    for (const entry of cases) {
      recordBinding(entry.dispatchId, entry.snapshot)
      const botResult = await resolveDispatchAccess(
        deps,
        { kind: 'bot', sessionId: 'chat-bot-a' },
        entry.dispatchId
      )
      if (entry.bot === 'reject') {
        expect(botResult).toMatchObject({ ok: false, reason: 'project_not_authorized' })
      } else {
        expect(botResult).toMatchObject({ ok: true, ctx: { permissions: entry.bot } })
      }
      const userResult = await resolveDispatchAccess(
        deps,
        { kind: 'user', accountId: 'user-perm', via: 'owner' },
        entry.dispatchId
      )
      if (entry.user === 'reject') {
        expect(userResult).toMatchObject({ ok: false, reason: 'project_not_authorized' })
      } else {
        expect(userResult).toMatchObject({ ok: true, ctx: { permissions: entry.user } })
      }
    }
  })
}
