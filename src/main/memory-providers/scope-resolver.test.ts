import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import Database from '../sqlite/sync-database'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import { MEMORY_ROLE_PERMISSIONS, ScopeResolver } from './scope-resolver'

const execFileAsync = promisify(execFile)

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Reviewer',
    hostId: 'local',
    folder: 'reviewer',
    folderWorkspaceId: 'folder-bot-1',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-bot-1',
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides
  }
}

describe('ScopeResolver', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('derives the exact same canonical projectKey from git common dir across main repo, child worktree, and symlink', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-scope-git-'))
    tempDirs.push(base)
    const mainRepo = join(base, 'repo')
    const childWorktree = join(base, 'wt-child')
    const symlinkDir = join(base, 'wt-symlink')

    await mkdir(mainRepo, { recursive: true })
    await execFileAsync('git', ['init'], { cwd: mainRepo })
    await execFileAsync('git', ['config', 'user.email', 'test@orca.invalid'], { cwd: mainRepo })
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: mainRepo })
    await execFileAsync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: mainRepo })
    await execFileAsync('git', ['worktree', 'add', '-b', 'feat/child', childWorktree], {
      cwd: mainRepo
    })
    await symlink(childWorktree, symlinkDir)

    const bot = makeBot({ projectId: 'proj-1' })
    const resolver = new ScopeResolver({
      bots: () => [bot],
      getRepo: (repoId) =>
        repoId === 'repo-1' ? { id: 'repo-1', displayName: 'orca', path: mainRepo } : undefined,
      getProjects: () => [
        {
          id: 'proj-1',
          displayName: 'Orca Project',
          members: [{ id: 'm1', displayName: 'orca', kind: 'git', repoId: 'repo-1' }],
          sourceRepoIds: ['repo-1']
        }
      ],
      getWorktreeMeta: (workspaceId) =>
        workspaceId === 'repo-1::wt-child'
          ? { botOwner: { installationId: 'inst-1', botId: bot.id, how: 'created' } }
          : undefined,
      defaultActorId: () => 'user-alice'
    })

    const botChatScope = await resolver.resolve({
      sessionId: 'chat-bot-1',
      workspaceId: 'folder:folder-bot-1',
      launchDirectory: '/tmp/bot-home'
    })
    const childWorktreeScope = await resolver.resolve({
      sessionId: 'worker-sess-1',
      workspaceId: 'repo-1::wt-child',
      launchDirectory: childWorktree
    })
    const directDir = await resolver.resolveProjectKeyForDirectory(mainRepo)
    const symlinkKey = await resolver.resolveProjectKeyForDirectory(symlinkDir)

    expect(botChatScope?.ctx.projectKey).toBe(directDir.projectKey)
    expect(childWorktreeScope?.ctx.projectKey).toBe(directDir.projectKey)
    expect(symlinkKey.projectKey).toBe(directDir.projectKey)
    expect(botChatScope?.ctx.projectKey).toHaveLength(16)
    expect(botChatScope?.ctx.actorId).toBe('user-alice')
    expect(botChatScope?.ctx.permissions).toEqual(MEMORY_ROLE_PERMISSIONS['bot-chat'])
  })

  it('falls back deterministically for non-git directories and assigns worker read-only shared/project permissions via orchestration DB', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-scope-nongit-'))
    tempDirs.push(base)
    const plainDir = join(base, 'plain-dir')
    await mkdir(plainDir, { recursive: true })

    const db = new Database(':memory:')
    db.exec(`
      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        coordinator_orca_session_id TEXT
      );
      CREATE TABLE dispatch_contexts (
        id TEXT PRIMARY KEY,
        run_id TEXT,
        creator_orca_session_id TEXT,
        assignee_orca_session_id TEXT,
        created_at INTEGER
      );
      CREATE TABLE worker_dispatches (
        dispatch_id TEXT,
        worktree_id TEXT,
        created_at INTEGER
      );
    `)
    db.prepare('INSERT INTO runs (id, coordinator_orca_session_id) VALUES (?, ?)').run(
      'run-1',
      'chat-bot-owner'
    )
    db.prepare(
      'INSERT INTO dispatch_contexts (id, run_id, creator_orca_session_id, assignee_orca_session_id, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run('ctx-1', 'run-1', 'chat-bot-owner', 'worker-session-42', 100)
    db.prepare(
      'INSERT INTO worker_dispatches (dispatch_id, worktree_id, created_at) VALUES (?, ?, ?)'
    ).run('ctx-1', 'ws-non-git', 100)

    const bot = makeBot({ id: 'bot-owner', chatSessionId: 'chat-bot-owner' })
    const resolver = new ScopeResolver({
      bots: () => [bot],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test SQLite instance implements db.prepare/exec needed by ScopeResolver.
      getOrchestrationDb: () => ({ db }) as unknown as OrchestrationDbConnection,
      resolveWorktreePath: (id) => (id === 'ws-non-git' ? plainDir : undefined)
    })

    const resolved = await resolver.resolve({
      sessionId: 'worker-session-42',
      workspaceId: 'ws-non-git'
    })

    expect(resolved?.bot.id).toBe('bot-owner')
    expect(resolved?.ctx.sessionRole).toBe('worker-dispatch')
    expect(resolved?.ctx.permissions).toEqual({
      botPrivate: 'none',
      botProject: 'ro',
      projectShared: 'ro',
      sessionScratch: 'rw'
    })
    expect(resolved?.ctx.projectKey).toBeTruthy()

    const lookAround = await resolver.resolve({
      sessionId: 'look-1',
      workspaceId: 'folder:folder-bot-1',
      sessionRole: 'look-around'
    })
    expect(lookAround?.ctx.permissions).toEqual(MEMORY_ROLE_PERMISSIONS['look-around'])
    db.close()
  })
})
