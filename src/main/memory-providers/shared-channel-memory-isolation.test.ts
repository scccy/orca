import type { IncomingMessage } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../shared/bot-types'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type {
  MemoryAfterTurnInput,
  MemoryProviderDescriptor
} from '../../shared/memory-providers/memory-provider-schemas'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import { authorizeMcpBody } from '../bots/tool-relay/bot-tool-relay-memory-authorize'
import {
  assertNoClientIdentityOverride,
  trustedIdentityHeaders
} from '../bots/tool-relay/bot-tool-relay-memory'
import { RelayRefusal } from '../bots/tool-relay/bot-tool-relay-requests'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import {
  defaultMemoryProviderConfigPath,
  MemoryProviderConfigStore
} from './memory-provider-config-store'
import { MemoryCredentialStore } from './memory-credential-store'
import { MemoryProviderRegistry } from './memory-provider-registry'
import { MemoryRuntimeCoordinator, ORCA_MEMORY_MCP_TOKEN_ENV } from './memory-runtime-coordinator'
import {
  createRuntimeMemoryProviderService,
  type RuntimeMemoryProviderHost
} from './runtime-memory-providers'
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
  return { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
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
    chatSessionId: 'chat-home',
    createdAt: 1_000,
    updatedAt: 1_000,
    externalMemory: { on: true, providerId: 'test-mem' },
    ...overrides
  }
}

function makeDescriptor(
  capabilities: Partial<MemoryProviderDescriptor['capabilities']> = {}
): MemoryProviderDescriptor {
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
      autoProvisionBotKey: false,
      ...capabilities
    },
    adminConfigSchema: [{ key: 'root_key', label: 'Root Key', type: 'string', secret: true }],
    botConfigSchema: [{ key: 'bot_key', label: 'Bot Key', type: 'string', secret: true }]
  }
}

function slackThreadLink(
  overrides: Partial<ExternalConversationLink> = {}
): ExternalConversationLink {
  return {
    source: 'slack',
    externalId: 'T1:C1:1700000000.000100',
    slackPlace: { teamId: 'T1', channelId: 'C1', threadTs: '1700000000.000100' },
    sessionId: 'slack-thread',
    agent: 'claude',
    paneKey: 'pane-1',
    bot: { kind: 'bot', botId: 'bot-1' },
    opener: { role: 'member', name: 'Bob' },
    createdAt: 1_000,
    ...overrides
  }
}

function slackDmLink(overrides: Partial<ExternalConversationLink> = {}): ExternalConversationLink {
  return {
    source: 'slack',
    externalId: 'T1:D9:D9',
    slackPlace: { teamId: 'T1', channelId: 'D9', threadTs: null },
    sessionId: 'slack-dm',
    agent: 'claude',
    paneKey: 'pane-dm',
    bot: { kind: 'bot', botId: 'bot-1' },
    opener: { role: 'member', name: 'Bob', dm: true },
    createdAt: 1_000,
    ...overrides
  }
}

function askerPerson(
  overrides: Partial<Extract<BotRequestAsker, { kind: 'person' }>> = {}
): BotRequestAsker {
  return {
    kind: 'person',
    source: 'slack',
    userId: 'U2',
    name: 'Bob',
    workspaceId: 'T1',
    role: 'member',
    ...overrides
  }
}

type ChatFixture = {
  links?: Record<string, ExternalConversationLink[]>
  askers?: Record<string, BotRequestAsker[]>
}

function makeResolver(fixture: ChatFixture = {}): ScopeResolver {
  const bot = makeBot()
  return new ScopeResolver({
    bots: () => [bot],
    getConversationLinks: (sessionId) => fixture.links?.[sessionId] ?? [],
    getOrchestrationDb: () =>
      ({
        getBotConversationActsFor: (sessionId: string) => {
          const actsFor = fixture.askers?.[sessionId]
          return actsFor ? { actsFor } : undefined
        }
      }) as unknown as OrchestrationDbConnection
  })
}

describe('shared-channel memory scope isolation', () => {
  it('fails closed when the conversation link store is unavailable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-shared-memory-store-'))
    try {
      const bot = makeBot()
      let store: RuntimeMemoryProviderHost['getStore'] extends () => infer S ? S : never = null
      const service = createRuntimeMemoryProviderService({
        userDataPath: dir,
        host: {
          bots: { list: () => [bot] },
          getStore: () => store,
          getExistingOrchestrationDb: () => null
        },
        botsRoot: () => dir,
        defaultActorId: () => null
      })
      const resolve = async (): Promise<void> => {
        const scope = await service.resolveBotScope({ botId: bot.id })
        expect(scope.ctx.chatVisibility).toBe('unknown')
        expect(scope.ctx.permissions).toEqual({
          botPrivate: 'none',
          botProject: 'none',
          projectShared: 'none',
          sessionScratch: 'none'
        })
      }

      await resolve()
      store = {
        getRepo: () => undefined,
        getWorktreeMeta: () => undefined
      }
      await resolve()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps an owner private home chat unchanged', async () => {
    const resolver = makeResolver({
      askers: { 'chat-home': [{ kind: 'owner' }], other: [{ kind: 'owner' }] }
    })
    const home = await resolver.resolve(
      { sessionId: 'chat-home', workspaceId: 'folder:folder-bot-1' },
      'runtime'
    )
    const unrecorded = await resolver.resolve(
      { sessionId: 'other', workspaceId: 'folder:folder-bot-1' },
      'runtime'
    )

    expect(home?.ctx.chatVisibility).toBe('private-home')
    expect(home?.ctx.isSharedChannel).toBe(false)
    expect(home?.ctx.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'rw'
    })
    expect(unrecorded?.ctx.chatVisibility).toBe('private-home')
    expect(unrecorded?.ctx.permissions).toEqual(home?.ctx.permissions)
  })

  it('blocks owner botPrivate and botProject memory for a shared Slack channel with a non-owner requester', async () => {
    const resolver = makeResolver({
      links: { 'slack-thread': [slackThreadLink()] },
      askers: { 'slack-thread': [askerPerson()] }
    })

    const scope = await resolver.resolve(
      { sessionId: 'slack-thread', workspaceId: 'folder:folder-bot-1' },
      'runtime'
    )

    expect(scope?.ctx).toMatchObject({
      chatVisibility: 'shared-channel',
      isSharedChannel: true,
      externalWorkspaceId: 'T1',
      externalChannelId: 'C1',
      requesterId: 'U2',
      isOwnerRequester: false
    })
    expect(scope?.ctx.permissions).toEqual({
      botPrivate: 'none',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'rw'
    })
  })

  it('blocks owner botPrivate memory even for the owner inside a shared Slack channel thread', async () => {
    const resolver = makeResolver({
      links: { 'slack-thread': [slackThreadLink({ opener: { role: 'owner', name: 'Alice' } })] },
      askers: {
        'slack-thread': [askerPerson({ userId: 'U1', name: 'Alice', role: 'owner' })]
      }
    })

    const scope = await resolver.resolve(
      { sessionId: 'slack-thread', workspaceId: 'folder:folder-bot-1' },
      'runtime'
    )

    expect(scope?.ctx.chatVisibility).toBe('shared-channel')
    expect(scope?.ctx.isOwnerRequester).toBe(true)
    expect(scope?.ctx.permissions.botPrivate).toBe('none')
    expect(scope?.ctx.permissions.botProject).toBe('none')
    expect(scope?.ctx.permissions.sessionScratch).toBe('rw')
  })

  it('blocks owner botPrivate memory for a non-owner Slack DM', async () => {
    const resolver = makeResolver({
      links: { 'slack-dm': [slackDmLink()] },
      askers: { 'slack-dm': [askerPerson()] }
    })

    const scope = await resolver.resolve(
      { sessionId: 'slack-dm', workspaceId: 'folder:folder-bot-1' },
      'runtime'
    )

    expect(scope?.ctx).toMatchObject({
      chatVisibility: 'non-owner',
      isSharedChannel: false,
      externalWorkspaceId: 'T1',
      externalChannelId: 'D9',
      requesterId: 'U2',
      isOwnerRequester: false
    })
    expect(scope?.ctx.permissions.botPrivate).toBe('none')
    expect(scope?.ctx.permissions.botProject).toBe('none')
  })

  it('fails closed when a shared channel identity is missing or cannot be verified', async () => {
    const resolver = makeResolver({
      links: {
        'missing-requester': [slackThreadLink({ sessionId: 'missing-requester' })],
        'missing-channel': [
          slackThreadLink({
            sessionId: 'missing-channel',
            externalId: 'opaque-thread',
            slackPlace: undefined,
            opener: { role: 'member', name: 'Bob' }
          })
        ],
        'wrong-workspace': [slackThreadLink({ sessionId: 'wrong-workspace' })]
      },
      askers: {
        'wrong-workspace': [askerPerson({ workspaceId: 'T-other' })]
      }
    })

    for (const sessionId of ['missing-requester', 'missing-channel', 'wrong-workspace']) {
      const scope = await resolver.resolve(
        { sessionId, workspaceId: 'folder:folder-bot-1' },
        'runtime'
      )
      expect(scope?.ctx.chatVisibility, sessionId).toBe('unknown')
      expect(scope?.ctx.permissions, sessionId).toEqual({
        botPrivate: 'none',
        botProject: 'none',
        projectShared: 'none',
        sessionScratch: 'none'
      })
    }
  })

  it('skips both recall and retain when a shared channel identity is unknown', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-shared-memory-'))
    const resetStore = installFakeEncryptedSecretStore()
    try {
      const registry = new MemoryProviderRegistry(
        new MemoryProviderConfigStore(defaultMemoryProviderConfigPath(dir)),
        new MemoryCredentialStore(dir)
      )
      const resolver = makeResolver({
        links: { 'slack-thread': [slackThreadLink()] }
      })
      const relay = new BotToolRelay(async () => new Response('{}'))
      const coordinator = new MemoryRuntimeCoordinator(registry, resolver, relay)
      const beforeTurn = vi.fn(async () => ({ items: [] }))
      const afterTurn = vi.fn(async (_input: MemoryAfterTurnInput) => undefined)
      const getSessionMcpConfig = vi.fn(async () => ({
        transport: 'http' as const,
        url: 'http://127.0.0.1:41234/mcp',
        headers: {},
        name: 'external-memory'
      }))
      registry.registerProvider({
        descriptor: makeDescriptor(),
        getStatus: async () => ({ ok: true, state: 'connected' }),
        describeScopes: async () => [],
        recall: async () => ({ items: [] }),
        write: async () => ({ ok: true }),
        forget: async () => ({ ok: true, removedCount: 0 }),
        beforeTurn,
        afterTurn,
        getSessionMcpConfig
      })

      const input = {
        sessionId: 'slack-thread',
        workspaceId: 'folder:folder-bot-1'
      }
      expect(
        await coordinator.beforeTurnRecall({ ...input, message: userMessage('what do you know?') })
      ).toBeNull()
      await coordinator.afterTurnRetain({
        ...input,
        turnId: 'turn-1',
        messages: [{ role: 'user', text: 'hello' }]
      })
      const tools = await coordinator.resolveSessionMemoryTools(
        {
          sessionId: 'slack-thread',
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

      expect(beforeTurn).not.toHaveBeenCalled()
      expect(afterTurn).not.toHaveBeenCalled()
      expect(getSessionMcpConfig).not.toHaveBeenCalled()
      expect(tools.servers).toHaveLength(0)
    } finally {
      resetStore()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('passes verified shared-channel context to tools and relays it with read-only headers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-shared-memory-relay-'))
    const resetStore = installFakeEncryptedSecretStore()
    try {
      const registry = new MemoryProviderRegistry(
        new MemoryProviderConfigStore(defaultMemoryProviderConfigPath(dir)),
        new MemoryCredentialStore(dir)
      )
      const resolver = makeResolver({
        links: { 'slack-thread': [slackThreadLink()] },
        askers: { 'slack-thread': [askerPerson()] }
      })
      const relay = new BotToolRelay(async () => new Response('{}'))
      const coordinator = new MemoryRuntimeCoordinator(registry, resolver, relay)
      const capturedBeforeTurn: unknown[] = []
      registry.registerProvider({
        descriptor: makeDescriptor({ sharedChannelIsolation: true }),
        getStatus: async () => ({ ok: true, state: 'connected' }),
        describeScopes: async () => [],
        recall: async () => ({ items: [] }),
        write: async () => ({ ok: true }),
        forget: async () => ({ ok: true, removedCount: 0 }),
        beforeTurn: async (input) => {
          capturedBeforeTurn.push(input)
          return { items: [] }
        },
        getSessionMcpConfig: async () => ({
          transport: 'http',
          url: 'http://127.0.0.1:41234/mcp',
          headers: {},
          name: 'external-memory'
        })
      })

      await coordinator.beforeTurnRecall({
        sessionId: 'slack-thread',
        workspaceId: 'folder:folder-bot-1',
        message: userMessage('what did we decide?')
      })
      expect(capturedBeforeTurn).toHaveLength(1)
      expect(capturedBeforeTurn[0]).toMatchObject({
        ctx: {
          chatVisibility: 'shared-channel',
          isSharedChannel: true,
          externalWorkspaceId: 'T1',
          externalChannelId: 'C1',
          requesterId: 'U2',
          isOwnerRequester: false,
          permissions: {
            botPrivate: 'none',
            botProject: 'none',
            projectShared: 'none',
            sessionScratch: 'rw'
          }
        }
      })

      const tools = await coordinator.resolveSessionMemoryTools(
        {
          sessionId: 'slack-thread',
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
      const token = tools.env[ORCA_MEMORY_MCP_TOKEN_ENV]
      expect(token).toBeTruthy()
      const grant = relay.resolveMemoryScope(token!)
      expect(grant?.scopeCtx.chatVisibility).toBe('shared-channel')
      expect(grant?.sharedChannelIsolation).toBe(true)
      expect(grant?.scopeCtx.externalWorkspaceId).toBe('T1')
      expect(grant?.scopeCtx.externalChannelId).toBe('C1')
      expect(grant?.scopeCtx.requesterId).toBe('U2')
      expect(grant?.scopeCtx.isOwnerRequester).toBe(false)

      const headers = trustedIdentityHeaders(grant!.scopeCtx)
      expect(headers).toMatchObject({
        'x-orca-memory-chat-visibility': 'shared-channel',
        'x-orca-memory-is-shared-channel': 'true',
        'x-orca-memory-external-workspace-id': 'T1',
        'x-orca-memory-external-channel-id': 'C1',
        'x-orca-memory-requester-id': 'U2',
        'x-orca-memory-is-owner-requester': 'false'
      })
      const trustedRequest = { headers } as unknown as IncomingMessage
      expect(() =>
        assertNoClientIdentityOverride(trustedRequest, 'test-mem', grant!.scopeCtx)
      ).not.toThrow()
      expect(() =>
        assertNoClientIdentityOverride(
          {
            headers: { ...headers, 'x-orca-memory-requester-id': 'U1' }
          } as unknown as IncomingMessage,
          'test-mem',
          grant!.scopeCtx
        )
      ).toThrow(RelayRefusal)

      const botprivateRead = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'recall', arguments: { query: 'private notes' } }
      })
      expect(() =>
        authorizeMcpBody(
          Buffer.from(botprivateRead),
          grant!.scopeCtx,
          [{ name: 'recall', access: 'read', scope: 'botPrivate' }],
          { sharedChannelIsolation: true }
        )
      ).toThrow(RelayRefusal)
      expect(() =>
        authorizeMcpBody(Buffer.from(botprivateRead), grant!.scopeCtx, undefined, {
          sharedChannelIsolation: true
        })
      ).toThrow(RelayRefusal)
      expect(() =>
        authorizeMcpBody(
          Buffer.from(botprivateRead),
          grant!.scopeCtx,
          [{ name: 'recall', access: 'read', scope: 'sessionScratch' }],
          { sharedChannelIsolation: true }
        )
      ).not.toThrow()
      for (const forged of [
        { chatVisibility: 'private-home' },
        { requesterId: 'U1' },
        { externalWorkspaceId: 'T-other' },
        { isSharedChannel: false }
      ]) {
        expect(() =>
          authorizeMcpBody(
            Buffer.from(
              JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: { name: 'recall', arguments: { query: 'x', ...forged } }
              })
            ),
            grant!.scopeCtx,
            undefined,
            { sharedChannelIsolation: true }
          )
        ).toThrow(RelayRefusal)
      }
      expect(() =>
        authorizeMcpBody(Buffer.from(botprivateRead), grant!.scopeCtx, [
          { name: 'recall', access: 'read', scope: 'sessionScratch' }
        ])
      ).toThrow(RelayRefusal)
    } finally {
      resetStore()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('fails closed for restricted chats when the provider lacks sharedChannelIsolation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-shared-memory-legacy-'))
    const resetStore = installFakeEncryptedSecretStore()
    try {
      const registry = new MemoryProviderRegistry(
        new MemoryProviderConfigStore(defaultMemoryProviderConfigPath(dir)),
        new MemoryCredentialStore(dir)
      )
      const resolver = makeResolver({
        links: { 'slack-thread': [slackThreadLink()] },
        askers: { 'slack-thread': [askerPerson()] }
      })
      const relay = new BotToolRelay(async () => new Response('{}'))
      const coordinator = new MemoryRuntimeCoordinator(registry, resolver, relay)
      const beforeTurn = vi.fn(async () => ({ items: [] }))
      const afterTurn = vi.fn(async (_input: MemoryAfterTurnInput) => undefined)
      const getSessionMcpConfig = vi.fn(async () => ({
        transport: 'http' as const,
        url: 'http://127.0.0.1:41234/mcp',
        headers: {},
        name: 'external-memory'
      }))
      const onSessionStart = vi.fn(async () => undefined)
      const onSessionEnd = vi.fn(async () => undefined)
      registry.registerProvider({
        descriptor: makeDescriptor(),
        getStatus: async () => ({ ok: true, state: 'connected' }),
        describeScopes: async () => [],
        recall: async () => ({ items: [] }),
        write: async () => ({ ok: true }),
        forget: async () => ({ ok: true, removedCount: 0 }),
        beforeTurn,
        afterTurn,
        getSessionMcpConfig,
        onSessionStart,
        onSessionEnd
      })

      const input = {
        sessionId: 'slack-thread',
        workspaceId: 'folder:folder-bot-1'
      }
      expect(
        await coordinator.beforeTurnRecall({ ...input, message: userMessage('what do you know?') })
      ).toBeNull()
      await coordinator.afterTurnRetain({
        ...input,
        turnId: 'turn-1',
        messages: [{ role: 'user', text: 'hello' }]
      })
      await coordinator.notifySessionLifecycle('start', input)
      await coordinator.notifySessionLifecycle('end', input)
      const tools = await coordinator.resolveSessionMemoryTools(
        {
          sessionId: 'slack-thread',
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

      expect(beforeTurn).not.toHaveBeenCalled()
      expect(afterTurn).not.toHaveBeenCalled()
      expect(getSessionMcpConfig).not.toHaveBeenCalled()
      expect(onSessionStart).not.toHaveBeenCalled()
      expect(onSessionEnd).not.toHaveBeenCalled()
      expect(tools.servers).toHaveLength(0)

      const scope = await resolver.resolve(input, 'runtime')
      const read = Buffer.from(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'recall', arguments: { query: 'x' } }
        })
      )
      const operations = [
        { name: 'recall', access: 'read' as const, scope: 'sessionScratch' as const }
      ]
      expect(() => authorizeMcpBody(read, scope!.ctx, operations)).toThrow(RelayRefusal)
      expect(() =>
        authorizeMcpBody(read, scope!.ctx, operations, { sharedChannelIsolation: true })
      ).not.toThrow()
    } finally {
      resetStore()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
