import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import Database from '../sqlite/sync-database'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import { ScopeResolver } from './scope-resolver'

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

  it('uses the same fork root for recall, retain and tools, even for nested forks', async () => {
    const bot = makeBot({ externalMemory: { on: true, providerId: 'memory' } })
    const workspaceId = 'folder:folder-bot-1'
    const parents = new Map([
      ['third', 'second'],
      ['second', 'first']
    ])
    const resolver = new ScopeResolver({
      bots: () => [bot],
      getSessionRecord: (id) => {
        const parent = parents.get(id)
        return {
          location: { workspaceId },
          ...(parent ? { forkedFrom: { sessionId: parent } } : {})
        }
      }
    })
    const sessionId = 'third'
    const recall = await resolver.resolve({ sessionId }, 'recall')
    const retain = await resolver.resolve({ sessionId, workspaceId }, 'runtime')
    expect(recall?.ctx.lineageRootId).toBe('first')
    expect(retain?.ctx.lineageRootId).toBe('first')
    parents.set('first', 'third')
    expect((await resolver.resolve({ sessionId }, 'runtime'))?.ctx.lineageRootId).toBe('third')
  })

  it('skips runtime project I/O for disabled bots but keeps inspection available', async () => {
    const bot = makeBot({ externalMemory: { on: false, providerId: 'memory' } })
    const other = makeBot({
      id: 'bot-2',
      folderWorkspaceId: 'folder-bot-2',
      externalMemory: { on: true, providerId: 'memory' }
    })
    const bots = [bot]
    const getSessionRecord = vi.fn(() => null)
    const resolveGitCommonDir = vi.fn(async () => null)
    const resolver = new ScopeResolver({
      bots: () => bots,
      getSessionRecord,
      resolveGitCommonDir,
      resolveRealPath: async (path) => path
    })
    const input = {
      sessionId: 'chat-bot-1',
      workspaceId: 'folder:folder-bot-1',
      launchDirectory: '/repo'
    }
    expect(await resolver.resolve(input, 'recall')).toBeNull()
    expect(getSessionRecord).not.toHaveBeenCalled()
    bots.push(other)
    expect(await resolver.resolve(input, 'runtime')).toBeNull()
    expect(await resolver.resolve(input, 'recall')).toBeNull()
    expect(resolveGitCommonDir).not.toHaveBeenCalled()
    expect((await resolver.resolve(input))?.ctx.projectKey).toBe('/repo')
    expect(resolveGitCommonDir).toHaveBeenCalledOnce()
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
    await execFileAsync('git', ['branch', '-M', 'main'], { cwd: mainRepo })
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
        workspaceId === 'repo-1::wt-child' || workspaceId.startsWith('repo-1::')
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
    const mainWorktreeScope = await resolver.resolve({
      sessionId: 'worker-sess-main',
      workspaceId: `repo-1::${mainRepo}`,
      launchDirectory: mainRepo
    })
    const directDir = await resolver.resolveProjectKeyForDirectory(mainRepo)
    const symlinkKey = await resolver.resolveProjectKeyForDirectory(symlinkDir)

    expect(botChatScope?.ctx.projectKey).toBe(directDir.projectKey)
    expect(childWorktreeScope?.ctx.projectKey).toBe(directDir.projectKey)
    expect(symlinkKey.projectKey).toBe(directDir.projectKey)
    expect(botChatScope?.ctx.projectKey).toHaveLength(16)
    expect(botChatScope?.ctx.actorId).toBe('user-alice')
    expect(botChatScope?.ctx.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'rw'
    })
    expect(botChatScope?.ctx.worktreeId).toBeUndefined()
    expect(botChatScope?.ctx.isMainWorktree).toBeUndefined()
    expect(botChatScope?.ctx.branch).toBeUndefined()
    expect(childWorktreeScope?.ctx.worktreeId).toBe('repo-1::wt-child')
    expect(childWorktreeScope?.ctx.isMainWorktree).toBe(false)
    expect(childWorktreeScope?.ctx.branch).toBe('feat/child')
    expect(mainWorktreeScope?.ctx.worktreeId).toBe(`repo-1::${mainRepo}`)
    expect(mainWorktreeScope?.ctx.isMainWorktree).toBe(true)
    expect(mainWorktreeScope?.ctx.branch).toBe('main')
  })

  it('falls back deterministically for non-git directories and limits worker permissions to its own private bank without a project binding', async () => {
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
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'rw'
    })
    expect(resolved?.ctx.projectKey).toBeTruthy()

    const lookAround = await resolver.resolve({
      sessionId: 'look-1',
      workspaceId: 'folder:folder-bot-1',
      sessionRole: 'look-around'
    })
    expect(lookAround?.ctx.permissions).toEqual({
      botPrivate: 'ro',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'none'
    })
    db.close()
  })
})
