import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Bot } from '../../../../shared/bot-types'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { BotToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import Database from '../../../sqlite/sync-database'
import { scaleRecord } from '../../agent-session/records/agent-session-scale.test-fixture'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcCallerIdentity } from '../callers/rpc-caller-identity'
import { RpcDispatcher } from '../dispatcher'
import type { RpcContext } from '../core'
import { MEMORY_PROVIDER_METHODS } from './memory-providers'
import {
  CHAT_A,
  CHAT_B,
  CHAT_C,
  CHAT_NORMAL,
  WORKER_A,
  makeBot,
  tempDirs,
  trackPrBotTestSecretStore
} from './memory-providers-prbots-kb-fixtures'
import { makeKnowledgeProvider } from './memory-providers-prbots-kb-fake-provider'

export async function setupHarness() {
  const dir = await mkdtemp(join(tmpdir(), 'orca-prbot-kb-'))
  tempDirs.push(dir)
  trackPrBotTestSecretStore()
  const dirA = join(dir, 'project-a')
  const dirB = join(dir, 'project-b')
  await mkdir(dirA, { recursive: true })
  await mkdir(dirB, { recursive: true })
  const bots: Bot[] = [
    makeBot({
      id: 'bot-a',
      name: 'Alpha PRBot',
      folder: 'alpha',
      folderWorkspaceId: 'ws-alpha',
      projectId: 'proj-a',
      chatSessionId: CHAT_A,
      externalMemory: { on: true, providerId: 'fake-mem', autoInjectMode: 'auto' }
    }),
    makeBot({
      id: 'bot-b',
      name: 'Beta PRBot',
      folder: 'beta',
      folderWorkspaceId: 'ws-beta',
      projectId: 'proj-b',
      chatSessionId: CHAT_B,
      externalMemory: { on: true, providerId: 'fake-mem', autoInjectMode: 'auto' }
    }),
    makeBot({
      id: 'bot-c',
      name: 'Gamma PRBot',
      folder: 'gamma',
      folderWorkspaceId: 'ws-gamma',
      chatSessionId: CHAT_C,
      externalMemory: { on: true, providerId: 'fake-mem', autoInjectMode: 'auto' }
    }),
    makeBot({
      id: 'bot-normal',
      name: 'Normal Bot',
      folder: 'normal',
      folderWorkspaceId: 'ws-normal',
      projectId: 'proj-b',
      chatSessionId: CHAT_NORMAL,
      externalMemory: { on: true, providerId: 'fake-mem' }
    })
  ]
  const projects = [
    {
      id: 'proj-a',
      displayName: 'Project A',
      members: [{ id: 'member-a', displayName: 'A', kind: 'git' as const, repoId: 'repo-a' }],
      sourceRepoIds: ['repo-a']
    },
    {
      id: 'proj-b',
      displayName: 'Project B',
      members: [{ id: 'member-b', displayName: 'B', kind: 'git' as const, repoId: 'repo-b' }],
      sourceRepoIds: ['repo-b']
    }
  ]
  const repos = new Map([
    ['repo-a', { id: 'repo-a', displayName: 'A', path: dirA }],
    ['repo-b', { id: 'repo-b', displayName: 'B', path: dirB }]
  ])
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE runs (id TEXT PRIMARY KEY, coordinator_orca_session_id TEXT);
    CREATE TABLE dispatch_contexts (
      id TEXT PRIMARY KEY,
      run_id TEXT,
      creator_orca_session_id TEXT,
      assignee_orca_session_id TEXT,
      created_at INTEGER
    );
  `)
  db.exec(`
    INSERT INTO runs VALUES ('run-a', '${CHAT_A}'), ('run-b', '${CHAT_B}');
    INSERT INTO dispatch_contexts VALUES
      ('dispatch-a', 'run-a', '${CHAT_A}', '${WORKER_A}', 1),
      ('dispatch-b', 'run-b', '${CHAT_B}', 'worker-b', 2);
  `)
  const records = new Map<
    string,
    { sessionId: string; provider: string; location: { workspaceId: string } }
  >([
    [
      CHAT_A,
      {
        sessionId: CHAT_A,
        provider: 'codex',
        location: { workspaceId: folderWorkspaceKey('ws-alpha') }
      }
    ],
    [
      CHAT_B,
      {
        sessionId: CHAT_B,
        provider: 'codex',
        location: { workspaceId: folderWorkspaceKey('ws-beta') }
      }
    ]
  ])
  const chatRecords = [
    scaleRecord(CHAT_A, folderWorkspaceKey('ws-alpha')),
    scaleRecord(CHAT_B, folderWorkspaceKey('ws-beta')),
    scaleRecord(CHAT_C, folderWorkspaceKey('ws-gamma')),
    scaleRecord(CHAT_NORMAL, folderWorkspaceKey('ws-normal')),
    scaleRecord(WORKER_A, folderWorkspaceKey('ws-alpha'))
  ]
  const chatViews = chatRecords.map(agentSessionConversationView)
  const structuredStore = {
    getConversation: (sessionId: string) =>
      chatViews.find((record) => record.sessionId === sessionId) ?? null,
    listConversations: () => chatViews,
    getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] }),
    requireWritableRecord: (sessionId: string) => {
      const record = chatRecords.find((candidate) => candidate.sessionId === sessionId)
      if (!record) {
        throw new Error(`Agent session "${sessionId}" not found`)
      }
      return record
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host double implements only the structured store methods exercised by these RPC tests.
  setStructuredAgentSessionHost({
    deps: { store: structuredStore }
  } as unknown as StructuredAgentSessionHost)
  const orchestrationDb = {
    db,
    getWorkerTerminalResourceByProcessIncarnation: () => undefined,
    hasRecordedStructuredWorkerSession: () => false
  }
  const relay = new BotToolRelay(async () => new Response('{}'))
  const service = new MemoryProviderService({
    userDataPath: dir,
    bots: () => bots,
    relay,
    getOrchestrationDb: () => orchestrationDb,
    getSessionRecord: (sessionId) => records.get(sessionId) ?? null,
    getProjects: () => projects,
    getRepo: (repoId) => repos.get(repoId)
  })
  const fake = makeKnowledgeProvider()
  const legacy = makeKnowledgeProvider({
    id: 'legacy-mem',
    sharedKnowledgeDocs: false,
    includeDeleteKb: false
  })
  const noShared = makeKnowledgeProvider({
    id: 'no-shared',
    sharedKnowledgeBase: false,
    sharedKnowledgeDocs: false,
    includeSharedKnowledge: false
  })
  service.registry.registerProvider(fake.provider)
  service.registry.registerProvider(legacy.provider)
  service.registry.registerProvider(noShared.provider)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime double implements only the RPC dependencies exercised by these tests.
  const runtime = {
    getRuntimeId: () => 'test-runtime',
    memoryProviders: service,
    getOrchestrationDb: () => orchestrationDb,
    ensureStructuredAgentSessionHost: async () => {},
    bots: {
      list: () => bots,
      update: async (botId: string, updater: (bot: Bot) => Partial<Bot> | null) => {
        const index = bots.findIndex((bot) => bot.id === botId)
        if (index === -1) {
          throw new Error(`Bot "${botId}" not found`)
        }
        const current = bots[index]!
        const updates = updater(current)
        if (updates === null) {
          return current
        }
        bots[index] = { ...current, ...updates, updatedAt: current.updatedAt + 1 }
        return bots[index]!
      }
    }
  } as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: MEMORY_PROVIDER_METHODS
  })
  let requestId = 1
  const call = async (
    method: string,
    params: Record<string, unknown>,
    caller: RpcCallerIdentity | undefined,
    options?: {
      pairedDeviceId?: string
      sessionId?: string
      windowKey?: string
      clientKind?: 'mobile' | 'runtime'
      plugin?: NonNullable<RpcContext['plugin']>
      callerScope?: RpcContext['callerScope']
    }
  ) =>
    dispatcher.dispatch(
      {
        id: `req-${requestId++}`,
        authToken: 'test',
        method,
        params,
        ...(options?.sessionId
          ? { orchestrationCompatibilityEvidence: { agentSessionId: options.sessionId } }
          : {})
      },
      {
        ...(caller ? { caller } : {}),
        ...(options?.pairedDeviceId ? { pairedDeviceId: options.pairedDeviceId } : {}),
        ...(options?.windowKey ? { windowKey: options.windowKey } : {}),
        ...(options?.clientKind ? { clientKind: options.clientKind } : {}),
        ...(options?.plugin ? { plugin: options.plugin } : {}),
        ...(options?.callerScope ? { callerScope: options.callerScope } : {})
      }
    )
  const replaceBot = (botId: string, update: (bot: Bot) => Bot): Bot => {
    const index = bots.findIndex((bot) => bot.id === botId)
    if (index === -1) {
      throw new Error(`Bot "${botId}" not found`)
    }
    bots[index] = update(bots[index]!)
    return bots[index]!
  }
  return {
    dir,
    dirA,
    dirB,
    bots,
    replaceBot,
    service,
    fake,
    legacy,
    noShared,
    call,
    cleanup: async () => {
      relay.close()
      db.close()
      await Promise.all(
        tempDirs.splice(0).map((entry) => rm(entry, { recursive: true, force: true }))
      )
    }
  }
}
