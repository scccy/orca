import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { MemoryProvider } from '../../../../shared/memory-providers/memory-provider-interface'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../callers/rpc-caller-identity'
import { RpcDispatcher } from '../dispatcher'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { MEMORY_PROVIDER_METHODS } from './memory-providers'

function installFakeEncryptedSecretStore(): () => void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plain) =>
      Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher) =>
      Buffer.from(cipher.toString('utf8').slice(4), 'base64').toString('utf8')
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

function makeBot(
  overrides: Partial<Bot> & { id: string; name: string; folder: string; folderWorkspaceId: string }
): Bot {
  return {
    hostId: 'local',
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

function makeTestProvider(): {
  provider: MemoryProvider
  lastAuthSeen: { adminSecrets: Record<string, string>; botSecrets: Record<string, string> }
} {
  const lastAuthSeen: { adminSecrets: Record<string, string>; botSecrets: Record<string, string> } =
    {
      adminSecrets: {},
      botSecrets: {}
    }
  const provider: MemoryProvider = {
    descriptor: {
      id: 'acme-mem',
      pluginId: 'acme.memory',
      name: 'Acme Memory',
      version: '1.0.0',
      summary: 'Test SPI provider',
      capabilities: {
        autoInject: true,
        autoRetain: true,
        sharedKnowledgeBase: true,
        autoProvisionBotKey: true
      },
      adminConfigSchema: [
        { key: 'endpoint', label: 'Endpoint', type: 'url', required: true },
        { key: 'root_key', label: 'Root Key', type: 'string', secret: true, required: true }
      ],
      botConfigSchema: [
        { key: 'bank_id', label: 'Bank ID', type: 'string' },
        { key: 'bot_key', label: 'Bot Key', type: 'string', secret: true }
      ]
    },
    getStatus: async (ctxOrInput) => {
      const auth = ctxOrInput && 'auth' in ctxOrInput ? ctxOrInput.auth : undefined
      lastAuthSeen.adminSecrets = auth?.adminSecrets ?? {}
      lastAuthSeen.botSecrets = auth?.botSecrets ?? {}
      const configured = Boolean(auth?.adminSecrets?.root_key)
      return {
        ok: configured,
        state: configured ? 'connected' : 'unconfigured',
        message: 'healthy'
      }
    },
    describeScopes: async (ctx) => [
      {
        id: 'bot-private',
        label: 'Bot Private',
        permission: ctx.permissions.botPrivate,
        location: `banks/${ctx.botId}`,
        description: 'Per-bot bank'
      }
    ],
    provisionBotKey: async (input) => {
      if (!input.adminSecrets?.root_key) {
        throw new Error('missing root_key')
      }
      return {
        botSecrets: { bot_key: `provisioned_key_for_${input.botId}` },
        botConfig: { bank_id: `bank-${input.botId}` }
      }
    },
    recall: async () => ({
      items: [{ id: 'r1', content: 'Remember to run pnpm check:changed', score: 0.95 }],
      formattedContext: 'Remember to run pnpm check:changed'
    }),
    write: async () => ({ ok: true }),
    forget: async () => ({ ok: true, removedCount: 1 }),
    sharedKnowledge: {
      ensureProjectKB: async ({ projectKey }) => ({ kbId: `kb-${projectKey}`, created: true }),
      ingestProjectDocs: async () => ({ ingestedCount: 5 }),
      linkBotToProjectKB: async () => ({ ok: true }),
      unlinkBotFromProjectKB: async () => ({ ok: true }),
      listLinkedKBs: async () => [
        {
          projectKey: 'proj-abc',
          kbId: 'kb-proj-abc',
          name: 'Proj ABC',
          linkedBotIds: ['other-bot'],
          docCount: 5
        }
      ]
    }
  }
  return { provider, lastAuthSeen }
}

function makeHarness(userDataPath: string, botsList: Bot[]) {
  const memoryProviders = new MemoryProviderService({
    userDataPath,
    bots: () => botsList
  })
  const runtime = {
    getRuntimeId: () => 'test-runtime',
    memoryProviders,
    bots: {
      list: () => botsList,
      update: async (botId: string, updater: (current: Bot) => Partial<Bot>) => {
        const idx = botsList.findIndex((b) => b.id === botId)
        if (idx === -1) {
          throw new Error(`Bot ${botId} not found`)
        }
        const next = { ...botsList[idx], ...updater(botsList[idx]) }
        botsList[idx] = next
        return next
      }
    }
  }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime implements the exact subset read by MEMORY_PROVIDER_METHODS.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: MEMORY_PROVIDER_METHODS
  })
  const call = async (method: string, params: unknown, caller: RpcCallerIdentity) =>
    dispatcher.dispatch({ id: `${method}-1`, authToken: 'test', method, params }, { caller })
  return { memoryProviders, botsList, call }
}

describe('memoryProviders RPC methods', () => {
  const tempDirs: string[] = []
  let resetStore: (() => void) | null = null

  afterEach(async () => {
    resetStore?.()
    resetStore = null
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('splits secret admin fields into encrypted storage, never returns plaintext secrets, and enforces main-bot delegation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-rpc-'))
    tempDirs.push(dir)
    resetStore = installFakeEncryptedSecretStore()

    const bots: Bot[] = [
      makeBot({
        id: 'main-bot',
        name: 'Coordinator',
        folder: 'coordinator',
        folderWorkspaceId: 'folder-main',
        chatSessionId: 'sess-main',
        externalMemory: { on: true, providerId: 'acme-mem' }
      }),
      makeBot({
        id: 'other-bot',
        name: 'Helper',
        folder: 'helper',
        agent: 'codex',
        folderWorkspaceId: 'folder-other',
        createdAt: 2_000,
        externalMemory: { on: true, providerId: 'acme-mem' }
      })
    ]
    const { memoryProviders, call } = makeHarness(dir, bots)
    const { provider, lastAuthSeen } = makeTestProvider()
    memoryProviders.registry.registerProvider(provider)

    // Agent CLI must not mutate global admin config.
    const cliAdminAttempt = await call(
      'memoryProviders.updateAdminConfig',
      { providerId: 'acme-mem', adminConfig: { endpoint: 'http://evil', root_key: 'rk_bad' } },
      LOCAL_CLI_RPC_CALLER
    )
    expect(cliAdminAttempt.ok).toBe(false)

    // Desktop owner splits secret vs non-secret automatically without returning root_key.
    const adminUpdate = await call(
      'memoryProviders.updateAdminConfig',
      {
        providerId: 'acme-mem',
        adminConfig: { endpoint: 'http://localhost:8888', root_key: 'rk_live_owner_secret' }
      },
      DESKTOP_RPC_CALLER
    )
    expect(adminUpdate.ok).toBe(true)
    expect(JSON.stringify(adminUpdate)).not.toContain('rk_live_owner_secret')

    const configOnDisk = await readFile(memoryProviders.configStore.path, 'utf8')
    expect(configOnDisk).toContain('http://localhost:8888')
    expect(configOnDisk).not.toContain('rk_live_owner_secret')

    const listRes = await call('memoryProviders.list', {}, DESKTOP_RPC_CALLER)
    expect(listRes.ok).toBe(true)
    expect(JSON.stringify(listRes)).not.toContain('rk_live_owner_secret')
    expect(listRes).toMatchObject({
      ok: true,
      result: { providers: [{ adminSecretConfigured: { root_key: true } }] }
    })

    // Without delegation, an agent CLI cannot invoke provisionBotKey.
    const undelegated = await call(
      'memoryProviders.provisionBotKey',
      { botId: 'other-bot', actingBotId: 'main-bot' },
      LOCAL_CLI_RPC_CALLER
    )
    expect(undelegated.ok).toBe(false)

    // Grant delegation to main-bot.
    const setDelegation = await call(
      'memoryProviders.setDelegation',
      { delegateBotId: 'main-bot' },
      DESKTOP_RPC_CALLER
    )
    expect(setDelegation.ok).toBe(true)

    // Non-delegated bot still fails.
    const wrongBot = await call(
      'memoryProviders.provisionBotKey',
      { botId: 'other-bot', actingBotId: 'other-bot' },
      LOCAL_CLI_RPC_CALLER
    )
    expect(wrongBot.ok).toBe(false)

    // Delegated main-bot succeeds via callerSessionId and stores bot_key in keychain vault only.
    const delegatedProvision = await call(
      'memoryProviders.provisionBotKey',
      { botId: 'other-bot', callerSessionId: 'sess-main' },
      LOCAL_CLI_RPC_CALLER
    )
    expect(delegatedProvision.ok).toBe(true)
    expect(JSON.stringify(delegatedProvision)).not.toContain('provisioned_key_for_other-bot')
    expect(JSON.stringify(delegatedProvision)).not.toContain('rk_live_owner_secret')
    expect(bots[1].externalMemory?.botConfig).toEqual({ bank_id: 'bank-other-bot' })
    expect(JSON.stringify(bots[1])).not.toContain('provisioned_key_for_other-bot')
    expect(
      await memoryProviders.credentialStore.getBotSecretsInternal('other-bot', 'acme-mem')
    ).toEqual({
      bot_key: 'provisioned_key_for_other-bot'
    })

    // Diagnose & describeBotScopes & syncProjectKb & testRecall work cleanly without exposing secrets.
    const diag = await call(
      'memoryProviders.diagnose',
      { providerId: 'acme-mem', botId: 'other-bot', actingBotId: 'main-bot' },
      LOCAL_CLI_RPC_CALLER
    )
    expect(diag.ok).toBe(true)
    expect(lastAuthSeen.adminSecrets.root_key).toBe('rk_live_owner_secret')
    expect(JSON.stringify(diag)).not.toContain('rk_live_owner_secret')

    const scopes = await call(
      'memoryProviders.describeBotScopes',
      { botId: 'other-bot' },
      DESKTOP_RPC_CALLER
    )
    expect(scopes.ok).toBe(true)
    expect(scopes).toMatchObject({
      ok: true,
      result: { scopes: [{ id: 'bot-private' }] }
    })

    const recall = await call(
      'memoryProviders.testRecall',
      { botId: 'other-bot', query: 'check changed' },
      DESKTOP_RPC_CALLER
    )
    expect(recall.ok).toBe(true)
    expect(JSON.stringify(recall)).toContain('Remember to run pnpm check:changed')
  })
})
