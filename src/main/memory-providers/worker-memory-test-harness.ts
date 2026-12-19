import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type {
  MemoryMcpToolOperation,
  MemoryProviderCapabilities
} from '../../shared/memory-providers/memory-provider-schemas'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import { DISPATCH_MEMORY_BINDINGS_SCHEMA_SQL } from '../runtime/orchestration/db/schema/migrate-v59'
import Database from '../sqlite/sync-database'
import { MemoryProviderService } from './memory-provider-service'
import type { ScopeResolverDeps } from './memory-scope-resolution'
import {
  cleanupWorkerMemoryTestResources,
  installFakeEncryptedSecretStore,
  makeBot,
  tempDirs
} from './worker-memory-test-support'
import { startUpstream } from './worker-memory-test-upstream'
import { createFakeMemoryProvider, type FakeMemoryState } from './worker-memory-test-fake-provider'

export async function setupHarness(options?: {
  capabilities?: Partial<MemoryProviderCapabilities>
  slowWritePrefix?: string
  defaultActorId?: string
  toolOperations?: MemoryMcpToolOperation[]
  extraTools?: string[]
  authorizeUpstream?: (authorization: string) => boolean
  getWorktreeMeta?: ScopeResolverDeps['getWorktreeMeta']
  getWorktreeGitInfo?: ScopeResolverDeps['getWorktreeGitInfo']
}) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-worker-memory-'))
  const botsRoot = join(dir, 'bots')
  const sharedDir = join(dir, 'shared-work')
  await mkdir(botsRoot, { recursive: true })
  await mkdir(sharedDir, { recursive: true })
  tempDirs.push(dir)
  installFakeEncryptedSecretStore()

  const bots: Bot[] = [
    makeBot({
      id: 'bot-a',
      name: 'Bot Alpha',
      projectId: 'proj-a',
      folder: 'alpha',
      folderWorkspaceId: 'ws-alpha',
      chatSessionId: 'chat-bot-a',
      externalMemory: {
        on: true,
        providerId: 'fake-mem',
        autoInjectMode: 'auto',
        botConfig: { bank_id: 'bank-bot-a' }
      }
    }),
    makeBot({
      id: 'bot-b',
      name: 'Bot Beta',
      projectId: 'proj-b',
      folder: 'beta',
      folderWorkspaceId: 'ws-beta',
      chatSessionId: 'chat-bot-b',
      externalMemory: {
        on: true,
        providerId: 'fake-mem',
        autoInjectMode: 'auto',
        botConfig: { bank_id: 'bank-bot-b' }
      }
    })
  ]
  await mkdir(join(botsRoot, 'alpha'), { recursive: true })
  await mkdir(join(botsRoot, 'beta'), { recursive: true })
  await writeFile(join(botsRoot, 'alpha', 'MEMORY.md'), '# Alpha\n')
  await writeFile(join(botsRoot, 'beta', 'MEMORY.md'), '# Beta\n')
  const projects = [
    {
      id: 'proj-a',
      displayName: 'Alpha',
      members: [{ id: 'member-a', displayName: 'Alpha', kind: 'git' as const, repoId: 'repo-a' }],
      sourceRepoIds: ['repo-a']
    },
    {
      id: 'proj-b',
      displayName: 'Beta',
      members: [{ id: 'member-b', displayName: 'Beta', kind: 'git' as const, repoId: 'repo-b' }],
      sourceRepoIds: ['repo-b']
    }
  ]
  const repos = new Map([
    ['repo-a', { id: 'repo-a', displayName: 'Alpha', path: sharedDir }],
    ['repo-b', { id: 'repo-b', displayName: 'Beta', path: sharedDir }]
  ])

  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE runs (id TEXT PRIMARY KEY, coordinator_orca_session_id TEXT);
    CREATE TABLE dispatch_contexts (
      id TEXT PRIMARY KEY,
      run_id TEXT,
      creator_orca_session_id TEXT,
      assignee_orca_session_id TEXT,
      created_at INTEGER,
      status TEXT NOT NULL DEFAULT 'dispatched'
    );
    CREATE TABLE worker_dispatches (dispatch_id TEXT, worktree_id TEXT, created_at INTEGER);
    CREATE TABLE remote_dispatch_attachments (dispatch_id TEXT, worktree_id TEXT, created_at INTEGER);
    ${DISPATCH_MEMORY_BINDINGS_SCHEMA_SQL};
  `)
  db.exec(`
    INSERT INTO runs VALUES ('run-a', 'chat-bot-a'), ('run-b', 'chat-bot-b');
    INSERT INTO dispatch_contexts VALUES
      ('dispatch-a', 'run-a', 'chat-bot-a', 'worker-a', 1, 'dispatched'),
      ('dispatch-b', 'run-b', 'chat-bot-b', 'worker-b', 2, 'dispatched'),
      ('dispatch-a2', 'run-a', 'chat-bot-a', 'worker-a2', 5, 'dispatched'),
      ('dispatch-b2', 'run-b', 'chat-bot-b', 'worker-b2', 6, 'dispatched'),
      ('dispatch-worker-creator', 'run-a', 'worker-a', 'worker-child', 3, 'dispatched'),
      ('dispatch-user-creator', 'run-a', 'user-session-in-alpha-home', 'worker-u', 4, 'dispatched'),
      ('dispatch-old', 'run-a', 'chat-bot-a', 'worker-old', 7, 'completed');
  `)
  const records = new Map<
    string,
    { sessionId: string; provider: string; location: { workspaceId: string } }
  >([
    [
      'chat-bot-a',
      {
        sessionId: 'chat-bot-a',
        provider: 'codex',
        location: { workspaceId: folderWorkspaceKey('ws-alpha') }
      }
    ],
    [
      'chat-bot-b',
      {
        sessionId: 'chat-bot-b',
        provider: 'codex',
        location: { workspaceId: folderWorkspaceKey('ws-beta') }
      }
    ],
    [
      'user-session-in-alpha-home',
      {
        sessionId: 'user-session-in-alpha-home',
        provider: 'codex',
        location: { workspaceId: folderWorkspaceKey('ws-alpha') }
      }
    ]
  ])

  const upstreamOptions = {
    ...(options?.slowWritePrefix ? { slowWritePrefix: options.slowWritePrefix } : {}),
    ...(options?.extraTools ? { extraTools: options.extraTools } : {}),
    ...(options?.authorizeUpstream ? { authorizeUpstream: options.authorizeUpstream } : {})
  }
  const upstream = await startUpstream(
    Object.keys(upstreamOptions).length > 0 ? upstreamOptions : undefined
  )
  const relay = new BotToolRelay((url, init) => fetch(url, init))
  const incarnations = new Map<string, string>()
  const service = new MemoryProviderService({
    userDataPath: dir,
    bots: () => bots,
    botsRoot: () => botsRoot,
    relay,
    ...(options?.defaultActorId ? { defaultActorId: () => options.defaultActorId ?? 'owner' } : {}),
    getOrchestrationDb: () => ({ db }),
    getSessionRecord: (sessionId) => records.get(sessionId) ?? null,
    getProjects: () => projects,
    getRepo: (repoId) => repos.get(repoId),
    resolveWorktreePath: (worktreeId) =>
      worktreeId === 'W1' || worktreeId === 'W2' ? sharedDir : undefined,
    ...(options?.getWorktreeMeta ? { getWorktreeMeta: options.getWorktreeMeta } : {}),
    ...(options?.getWorktreeGitInfo ? { getWorktreeGitInfo: options.getWorktreeGitInfo } : {}),
    getTerminalProcessIncarnation: (handle) => incarnations.get(handle) ?? null
  })

  const state: FakeMemoryState = {
    beforeTurn: [],
    afterTurn: [],
    starts: [],
    ends: [],
    ctxs: [],
    directRecall: 0,
    directWrite: 0,
    failBeforeTurn: false,
    failAfterTurn: false,
    kbLinks: null
  }
  const provider = createFakeMemoryProvider({
    state,
    upstreamUrl: upstream.url,
    ...(options?.capabilities ? { capabilities: options.capabilities } : {}),
    ...(options?.toolOperations ? { toolOperations: options.toolOperations } : {})
  })
  service.registry.registerProvider(provider)
  await service.configStore.updateAdminConfig('fake-mem', { endpoint: 'https://fake-memory.test' })
  await service.credentialStore.setAdminSecrets('fake-mem', { root_key: 'root-secret' })
  for (const botId of ['bot-a', 'bot-b']) {
    await service.credentialStore.setBotSecrets(botId, 'fake-mem', {
      bot_key: `bot-key-${botId}-secret`
    })
  }
  const botHome = (bot: Bot): string => join(botsRoot, bot.folder)

  return {
    bots,
    db,
    dir,
    botsRoot,
    sharedDir,
    upstream,
    relay,
    service,
    provider,
    state,
    incarnations,
    setIncarnation: (handle: string, value = `pty-${handle}:inc-1`) => {
      incarnations.set(handle, value)
    },
    botHome,
    cleanup: async () => {
      relay.close()
      await cleanupWorkerMemoryTestResources()
    }
  }
}
