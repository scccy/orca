import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  type AgentSessionRecord
} from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../shared/bot-types'
import type {
  MemoryAfterTurnInput,
  MemoryProviderDescriptor
} from '../../shared/memory-providers/memory-provider-schemas'
import type { MemoryProvider } from '../../shared/memory-providers/memory-provider-interface'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import {
  defaultMemoryProviderConfigPath,
  MemoryProviderConfigStore
} from './memory-provider-config-store'
import { MemoryCredentialStore } from './memory-credential-store'
import { MemoryProviderRegistry } from './memory-provider-registry'
import { MemoryRuntimeCoordinator, ORCA_MEMORY_MCP_TOKEN_ENV } from './memory-runtime-coordinator'
import { buildMemoryCoordinatorWiringHooks, mergeSessionMemoryTools } from './memory-session-wiring'
import { ScopeResolver } from './scope-resolver'

function installFakeEncryptedSecretStore(): () => void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plain) => Buffer.from(Buffer.from(plain, 'utf8').toString('base64'), 'utf8'),
    decryptString: (cipher) => Buffer.from(cipher.toString('utf8'), 'base64').toString('utf8')
  })
  return () => {
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => 'unavailable',
      encryptString: () => {
        throw new Error('unavailable')
      },
      decryptString: () => {
        throw new Error('unavailable')
      }
    })
  }
}

function userMessage(text: string): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  }
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Alpha',
    hostId: 'local',
    folder: 'alpha',
    folderWorkspaceId: 'folder-bot-1',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides
  }
}

function makeDescriptor(): MemoryProviderDescriptor {
  return {
    id: 'test-mem',
    pluginId: 'test.mem',
    name: 'TestMemory',
    version: '1.0.0',
    summary: 'Test external memory provider',
    capabilities: {
      autoInject: true,
      autoRetain: true,
      sharedKnowledgeBase: false,
      autoProvisionBotKey: false
    },
    adminConfigSchema: [{ key: 'root_key', label: 'Root Key', type: 'string', secret: true }],
    botConfigSchema: [{ key: 'bot_key', label: 'Bot Key', type: 'string', secret: true }]
  }
}

describe('MemoryRuntimeCoordinator', () => {
  const tempDirs: string[] = []
  let resetStore: (() => void) | null = null

  afterEach(async () => {
    vi.useRealTimers()
    resetStore?.()
    resetStore = null
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('degrades gracefully to null when beforeTurn exceeds timeout or throws', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-coord-timeout-'))
    tempDirs.push(dir)
    resetStore = installFakeEncryptedSecretStore()

    const configStore = new MemoryProviderConfigStore(defaultMemoryProviderConfigPath(dir))
    const credentialStore = new MemoryCredentialStore(dir)
    const registry = new MemoryProviderRegistry(configStore, credentialStore)
    const bot = makeBot({
      externalMemory: { on: true, providerId: 'test-mem', autoInjectMode: 'auto' }
    })
    const resolver = new ScopeResolver({ bots: () => [bot] })
    const relay = new BotToolRelay(async () => new Response('{}'))
    const coordinator = new MemoryRuntimeCoordinator(registry, resolver, relay)

    let mode: 'hang' | 'throw' | 'ok' = 'hang'
    let onBeforeTurnEnter: (() => void) | null = null
    const provider: MemoryProvider = {
      descriptor: makeDescriptor(),
      getStatus: async () => ({ ok: true, state: 'connected' }),
      describeScopes: async () => [],
      recall: async () => ({ items: [] }),
      write: async () => ({ ok: true }),
      forget: async () => ({ ok: true, removedCount: 0 }),
      beforeTurn: async () => {
        onBeforeTurnEnter?.()
        if (mode === 'hang') {
          return new Promise(() => undefined)
        }
        if (mode === 'throw') {
          throw new Error('upstream 503')
        }
        return { items: [{ id: '1', content: 'User prefers concise diffs', scope: 'bot-private' }] }
      }
    }
    registry.registerProvider(provider, { recallTimeoutMs: 30, retainTimeoutMs: 1_000 })

    vi.useFakeTimers()
    try {
      const entered = new Promise<void>((resolve) => {
        onBeforeTurnEnter = resolve
      })
      const pendingTimeout = coordinator.beforeTurnRecall({
        sessionId: 'sess-1',
        workspaceId: 'folder:folder-bot-1',
        message: userMessage('Review this change')
      })
      await entered
      await vi.advanceTimersByTimeAsync(50)
      const timedOut = await pendingTimeout
      expect(timedOut).toBeNull()
    } finally {
      vi.useRealTimers()
    }

    mode = 'throw'
    const errored = await coordinator.beforeTurnRecall({
      sessionId: 'sess-1',
      workspaceId: 'folder:folder-bot-1',
      message: userMessage('Review this change')
    })
    expect(errored).toBeNull()

    mode = 'ok'
    const recalled = await coordinator.beforeTurnRecall({
      sessionId: 'sess-1',
      workspaceId: 'folder:folder-bot-1',
      message: userMessage('Review this change')
    })
    expect(recalled).toContain('TestMemory')
    expect(recalled).toContain('User prefers concise diffs')
  })

  it('redacts secret patterns and provider secrets before afterTurn retain', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-coord-retain-'))
    tempDirs.push(dir)
    resetStore = installFakeEncryptedSecretStore()

    const configStore = new MemoryProviderConfigStore(defaultMemoryProviderConfigPath(dir))
    const credentialStore = new MemoryCredentialStore(dir)
    await credentialStore.setAdminSecrets('test-mem', { root_key: 'root_secret_token_999' })
    await credentialStore.setBotSecrets('bot-1', 'test-mem', { bot_key: 'bot_secret_token_888' })

    const registry = new MemoryProviderRegistry(configStore, credentialStore)
    const bot = makeBot({
      externalMemory: { on: true, providerId: 'test-mem' }
    })
    const resolver = new ScopeResolver({ bots: () => [bot] })
    const relay = new BotToolRelay(async () => new Response('{}'))
    const coordinator = new MemoryRuntimeCoordinator(registry, resolver, relay)

    let captured: MemoryAfterTurnInput | null = null
    registry.registerProvider({
      descriptor: makeDescriptor(),
      getStatus: async () => ({ ok: true, state: 'connected' }),
      describeScopes: async () => [],
      recall: async () => ({ items: [] }),
      write: async () => ({ ok: true }),
      forget: async () => ({ ok: true, removedCount: 0 }),
      afterTurn: async (input) => {
        captured = input
      }
    })

    await coordinator.afterTurnRetain({
      sessionId: 'sess-1',
      workspaceId: 'folder:folder-bot-1',
      turnId: 'turn-1',
      messages: [
        {
          role: 'user',
          text: 'Here are credentials root_secret_token_999 and bot_secret_token_888 and sk-proj-abcdef1234567890abcdef'
        },
        {
          role: 'assistant',
          text: 'Auth header Authorization: Bearer topsecretbearervalue123',
          toolCalls: [{ name: 'bash', summary: 'curl -H "x-api-key: bot_secret_token_888"' }]
        }
      ]
    })

    expect(captured).not.toBeNull()
    const payload = JSON.stringify(captured!.messages)
    expect(payload).not.toContain('root_secret_token_999')
    expect(payload).not.toContain('bot_secret_token_888')
    expect(payload).not.toContain('sk-proj-abcdef1234567890abcdef')
    expect(payload).not.toContain('topsecretbearervalue123')
  })

  it('drains pending retains, retries a failed turn, and dedupes a successful one', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-coord-drain-'))
    tempDirs.push(dir)
    resetStore = installFakeEncryptedSecretStore()

    const configStore = new MemoryProviderConfigStore(defaultMemoryProviderConfigPath(dir))
    const credentialStore = new MemoryCredentialStore(dir)
    const registry = new MemoryProviderRegistry(configStore, credentialStore)
    const bot = makeBot({
      externalMemory: { on: true, providerId: 'test-mem' }
    })
    const resolver = new ScopeResolver({ bots: () => [bot] })
    const relay = new BotToolRelay(async () => new Response('{}'))
    const coordinator = new MemoryRuntimeCoordinator(registry, resolver, relay)

    let entered: (() => void) | null = null
    let release: (() => void) | null = null
    let failNext = true
    const afterTurn = vi.fn(async () => {
      entered?.()
      await new Promise<void>((resolve) => {
        release = resolve
      })
      if (failNext) {
        failNext = false
        throw new Error('upstream 503')
      }
    })
    registry.registerProvider({
      descriptor: makeDescriptor(),
      getStatus: async () => ({ ok: true, state: 'connected' }),
      describeScopes: async () => [],
      recall: async () => ({ items: [] }),
      write: async () => ({ ok: true }),
      forget: async () => ({ ok: true, removedCount: 0 }),
      afterTurn
    })
    const input = {
      sessionId: 'sess-drain',
      workspaceId: 'folder:folder-bot-1',
      turnId: 'turn-1',
      messages: [{ role: 'user' as const, text: 'remember this' }]
    }

    const firstEntered = new Promise<void>((resolve) => {
      entered = resolve
    })
    const first = coordinator.afterTurnRetain(input)
    await firstEntered
    release!()
    await first
    expect(afterTurn).toHaveBeenCalledTimes(1)

    const secondEntered = new Promise<void>((resolve) => {
      entered = resolve
    })
    const second = coordinator.afterTurnRetain(input)
    await secondEntered
    let drained = false
    const drain = coordinator.waitForPendingRetains('sess-drain', 1_000).then(() => {
      drained = true
    })
    await Promise.resolve()
    expect(drained).toBe(false)
    release!()
    await drain
    expect(drained).toBe(true)
    await second
    expect(afterTurn).toHaveBeenCalledTimes(2)

    await coordinator.afterTurnRetain(input)
    expect(afterTurn).toHaveBeenCalledTimes(2)
  })

  it('mints scope-bound BotToolRelay MCP grants without leaking upstream provider secrets into agent env', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-coord-mcp-'))
    tempDirs.push(dir)
    resetStore = installFakeEncryptedSecretStore()

    const configStore = new MemoryProviderConfigStore(defaultMemoryProviderConfigPath(dir))
    const credentialStore = new MemoryCredentialStore(dir)
    await credentialStore.setBotSecrets('bot-1', 'test-mem', { bot_key: 'bk_upstream_private_123' })

    const registry = new MemoryProviderRegistry(configStore, credentialStore)
    const bot = makeBot({
      externalMemory: { on: true, providerId: 'test-mem' }
    })
    const resolver = new ScopeResolver({ bots: () => [bot] })
    const relay = new BotToolRelay(async () => new Response('{}'))
    const coordinator = new MemoryRuntimeCoordinator(registry, resolver, relay)

    registry.registerProvider({
      descriptor: makeDescriptor(),
      getStatus: async () => ({ ok: true, state: 'connected' }),
      describeScopes: async () => [],
      recall: async () => ({ items: [] }),
      write: async () => ({ ok: true }),
      forget: async () => ({ ok: true, removedCount: 0 }),
      getSessionMcpConfig: async (_ctx, auth) => ({
        transport: 'http',
        url: 'http://127.0.0.1:41234/mcp',
        headers: { Authorization: `Bearer ${auth?.botSecrets?.bot_key ?? ''}` },
        name: 'external-memory'
      })
    })

    const tools = await coordinator.resolveSessionMemoryTools(
      {
        sessionId: 'sess-claude-1',
        provider: 'claude',
        location: {
          workspaceId: 'folder:folder-bot-1',
          executionHostId: 'local',
          wslDistro: null,
          workspaceKind: 'folder'
        }
      },
      dir,
      SessionMcpTools.none
    )

    expect(tools.servers).toHaveLength(1)
    const server = tools.servers[0]
    expect('url' in server && server.url).toContain('/memory-mcp/test-mem/mcp')
    const token = tools.env[ORCA_MEMORY_MCP_TOKEN_ENV]
    expect(token).toBeTruthy()
    expect(JSON.stringify(tools)).not.toContain('bk_upstream_private_123')

    const grant = relay.resolveMemoryScope(token)
    expect(grant?.providerId).toBe('test-mem')
    expect(grant?.scopeCtx.botId).toBe('bot-1')
    expect(grant?.upstream.headers?.Authorization).toBe('Bearer bk_upstream_private_123')

    await relay.revoke('bot-1')
    expect(relay.resolveMemoryScope(token)).toBeNull()
  })

  it('triggers 0 git queries across message send and turn lifecycle when externalMemory is disabled or missing providerId', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-coord-nogit-'))
    tempDirs.push(dir)
    resetStore = installFakeEncryptedSecretStore()

    const configStore = new MemoryProviderConfigStore(defaultMemoryProviderConfigPath(dir))
    const credentialStore = new MemoryCredentialStore(dir)
    const registry = new MemoryProviderRegistry(configStore, credentialStore)

    const disabledBot = makeBot({
      id: 'bot-off',
      folderWorkspaceId: 'folder-off',
      chatSessionId: 'sess-off',
      projectId: 'proj-1',
      externalMemory: { on: false, providerId: 'test-mem' }
    })
    const noProviderBot = makeBot({
      id: 'bot-no-provider',
      folderWorkspaceId: 'folder-no-provider',
      chatSessionId: 'sess-no-provider',
      projectId: 'proj-1',
      externalMemory: { on: true, providerId: null }
    })
    const unconfiguredBot = makeBot({
      id: 'bot-unconfigured',
      folderWorkspaceId: 'folder-unconfigured',
      chatSessionId: 'sess-unconfigured',
      projectId: 'proj-1'
    })
    const enabledBot = makeBot({
      id: 'bot-on',
      folderWorkspaceId: 'folder-on',
      chatSessionId: 'sess-on',
      projectId: 'proj-1',
      externalMemory: { on: true, providerId: 'test-mem', autoInjectMode: 'auto' }
    })

    const makeRecord = (sessionId: string, folderWorkspaceId: string): AgentSessionRecord => ({
      schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
      sessionId,
      provider: 'dsh',
      providerHandleChain: [],
      accountHome: { variable: 'HOME', path: dir },
      location: {
        workspaceId: `folder:${folderWorkspaceId}`,
        executionHostId: 'local',
        wslDistro: null,
        workspaceKind: 'folder'
      },
      lease: {
        sessionId,
        runtimeKind: 'native',
        runtimeFence: 0,
        handoffStage: null,
        provenHandleLinkId: null,
        ownerProcess: null,
        reservedSpawnToken: null,
        leaseDeadlineAt: 0,
        lastRenewedAt: 0,
        handoffOperationId: null,
        claimKeyId: 'k1',
        claimStatus: 'released',
        unreconciled: false,
        deathEvidence: null
      },
      createdAt: 1_000,
      updatedAt: 1_000
    })
    const sessionRecords = new Map<string, AgentSessionRecord>([
      ['sess-off', makeRecord('sess-off', 'folder-off')],
      ['sess-no-provider', makeRecord('sess-no-provider', 'folder-no-provider')],
      ['sess-unconfigured', makeRecord('sess-unconfigured', 'folder-unconfigured')],
      ['sess-on', makeRecord('sess-on', 'folder-on')]
    ])

    const resolveGitCommonDir = vi.fn(async (directory: string) => `${directory}/.git`)
    const resolver = new ScopeResolver({
      bots: () => [disabledBot, noProviderBot, unconfiguredBot, enabledBot],
      getProjects: () => [
        {
          id: 'proj-1',
          displayName: 'Orca Project',
          members: [{ id: 'm1', displayName: 'orca', kind: 'git', repoId: 'repo-1' }],
          sourceRepoIds: ['repo-1']
        }
      ],
      getRepo: (repoId) =>
        repoId === 'repo-1' ? { id: 'repo-1', displayName: 'orca', path: '/repo' } : undefined,
      getSessionRecord: (sessionId) => sessionRecords.get(sessionId) ?? null,
      resolveGitCommonDir,
      resolveRealPath: async (target) => target
    })
    const relay = new BotToolRelay(async () => new Response('{}'))
    const coordinator = new MemoryRuntimeCoordinator(registry, resolver, relay)
    const beforeTurn = vi.fn(async () => ({ items: [] }))
    const afterTurn = vi.fn(async () => undefined)
    registry.registerProvider({
      descriptor: makeDescriptor(),
      getStatus: async () => ({ ok: true, state: 'connected' }),
      describeScopes: async () => [],
      recall: async () => ({ items: [] }),
      write: async () => ({ ok: true }),
      forget: async () => ({ ok: true, removedCount: 0 }),
      beforeTurn,
      afterTurn
    })

    const hooks = buildMemoryCoordinatorWiringHooks(coordinator, () => undefined)
    let emitCompletion:
      | ((event: {
          type: 'completion'
          completion: { sessionId: string; turnId: string; outcome: 'completed' }
        }) => void)
      | null = null
    let journalReadsCount = 0
    const completionHost = {
      deps: { store: { getRecord: (sessionId: string) => sessionRecords.get(sessionId) ?? null } },
      subscribeTurnCompletions: ({
        emit
      }: {
        emit: (event: {
          type: 'completion'
          completion: { sessionId: string; turnId: string; outcome: 'completed' }
        }) => void
      }) => {
        emitCompletion = emit
        return () => undefined
      },
      journalReads: async () => {
        journalReadsCount += 1
        return {
          operationWindow: async () => ({
            snapshot: {
              items: [{ id: 'item-1', sequence: 1, body: userMessage('hello') }],
              cursor: { sequence: 1 }
            }
          }),
          canonicalItemIds: async () => new Set<string>()
        }
      }
    }
    coordinator.attachTurnCompletionHost(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host stub provides the exact store/journal methods used by attachTurnCompletionHost.
      completionHost as unknown as Parameters<
        MemoryRuntimeCoordinator['attachTurnCompletionHost']
      >[0],
      { resolveWorkspacePath: async () => '/repo' }
    )

    for (const bot of [disabledBot, noProviderBot, unconfiguredBot]) {
      const record = sessionRecords.get(bot.chatSessionId!)!
      expect(await hooks.externalMemoryRecall!(record.sessionId, userMessage('hi'))).toBeNull()
      expect(await hooks.resolveSessionMemoryGuard!(record, '/repo')).toBeNull()
      expect(
        await mergeSessionMemoryTools(coordinator, record, '/repo', SessionMcpTools.none, {
          relays: false
        })
      ).toBe(SessionMcpTools.none)
      await coordinator.afterTurnRetain({
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        launchDirectory: '/repo',
        turnId: 'turn-off',
        messages: [{ role: 'user', text: 'hello' }]
      })
      await coordinator.notifySessionLifecycle('start', {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        launchDirectory: '/repo'
      })
      emitCompletion!({
        type: 'completion',
        completion: { sessionId: record.sessionId, turnId: 'turn-off', outcome: 'completed' }
      })
    }
    await vi.waitFor(() => {
      expect(journalReadsCount).toBe(3)
    })

    expect(resolveGitCommonDir).not.toHaveBeenCalled()
    expect(beforeTurn).not.toHaveBeenCalled()
    expect(afterTurn).not.toHaveBeenCalled()

    await hooks.externalMemoryRecall!('sess-on', userMessage('remember my preference'))
    expect(resolveGitCommonDir).toHaveBeenCalledOnce()
    expect(beforeTurn).toHaveBeenCalledOnce()
  })

  it('honors configured reflectTimeoutMs in beforeTurnRecall beyond default recallTimeoutMs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-coord-reftimeout-'))
    tempDirs.push(dir)
    resetStore = installFakeEncryptedSecretStore()

    const configStore = new MemoryProviderConfigStore(defaultMemoryProviderConfigPath(dir))
    await configStore.updateAdminConfig('test-mem', { reflectTimeoutMs: '200' })
    const credentialStore = new MemoryCredentialStore(dir)
    const registry = new MemoryProviderRegistry(configStore, credentialStore)
    const bot = makeBot({
      externalMemory: { on: true, providerId: 'test-mem', autoInjectMode: 'auto' }
    })
    const resolver = new ScopeResolver({ bots: () => [bot] })
    const relay = new BotToolRelay(async () => new Response('{}'))
    const coordinator = new MemoryRuntimeCoordinator(registry, resolver, relay)

    let onEnter: (() => void) | null = null
    let finishBeforeTurn: (() => void) | null = null
    registry.registerProvider(
      {
        descriptor: makeDescriptor(),
        getStatus: async () => ({ ok: true, state: 'connected' }),
        describeScopes: async () => [],
        recall: async () => ({ items: [] }),
        write: async () => ({ ok: true }),
        forget: async () => ({ ok: true, removedCount: 0 }),
        beforeTurn: async () => {
          onEnter?.()
          await new Promise<void>((resolve) => {
            finishBeforeTurn = resolve
          })
          return { items: [{ id: '1', content: 'Synthesized slow reflect', scope: 'bot-private' }] }
        }
      },
      { recallTimeoutMs: 20, retainTimeoutMs: 1_000 }
    )

    vi.useFakeTimers()
    try {
      const entered = new Promise<void>((resolve) => {
        onEnter = resolve
      })
      const pending = coordinator.beforeTurnRecall({
        sessionId: 'sess-1',
        workspaceId: 'folder:folder-bot-1',
        message: userMessage('reflect test')
      })
      await entered
      await vi.advanceTimersByTimeAsync(50)
      finishBeforeTurn!()
      const recalled = await pending
      expect(recalled).toContain('Synthesized slow reflect')
    } finally {
      vi.useRealTimers()
    }
  })
})
