import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type {
  MemoryProvider,
  MemoryProviderProvisionBotKeyInput,
  MemoryProviderProvisionBotKeyResult,
  MemoryProviderStatusInput
} from '../../../../shared/memory-providers/memory-provider-interface'
import type {
  MemoryProviderCapabilities,
  MemoryProviderStatus,
  MemoryScopeContext
} from '../../../../shared/memory-providers/memory-provider-schemas'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import type { MemoryProviderPluginHost } from '../../../memory-providers/memory-provider-registry'
import type { DiscoveredPlugin } from '../../../plugins/discovery/plugin-discovery'
import type { PluginWorkerHandle } from '../../../plugins/workers/parent-process/plugin-host-process-types'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import { RpcDispatcher } from '../dispatcher'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcResponse, RpcSuccess } from '../core'
import { MEMORY_PROVIDER_METHODS } from './memory-providers'

const ADMIN_SECRET = 'rk_root_secret_value_123'

function expectOk(res: RpcResponse): RpcSuccess {
  expect(res.ok).toBe(true)
  if (!res.ok) {
    throw new Error('Expected RPC success')
  }
  return res
}

function expectResult<T>(res: RpcResponse): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each test asserts the RPC result shape through this explicit generic
  return expectOk(res).result as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: harness mirrors the runtime subset used by MEMORY_PROVIDER_METHODS.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: MEMORY_PROVIDER_METHODS
  })
  const call = async (method: string, params: unknown, caller = DESKTOP_RPC_CALLER) =>
    dispatcher.dispatch({ id: `${method}-1`, authToken: 'test', method, params }, { caller })
  return { memoryProviders, botsList, call }
}

function makeFakeProvider(options?: { capabilities?: Partial<MemoryProviderCapabilities> }) {
  const banks = new Map<string, { id: string; content: string }[]>()
  const provisionCalls: MemoryProviderProvisionBotKeyInput[] = []
  let nextId = 0
  let statusHandler = (
    _input?: Partial<MemoryScopeContext> | MemoryProviderStatusInput
  ): MemoryProviderStatus => ({ ok: true, state: 'connected', message: 'fake healthy' })
  let provisionHandler = (
    input: MemoryProviderProvisionBotKeyInput
  ): MemoryProviderProvisionBotKeyResult => ({
    botSecrets: { bot_key: `bot-key-${input.botId}-secret` },
    botConfig: { bank_id: `bank-${input.botId}` }
  })

  const bankFor = (input: {
    ctx?: { botId?: string }
    auth?: { botConfig?: Record<string, unknown>; botSecrets?: Record<string, string> }
  }): string => {
    const botId = input.ctx?.botId ?? ''
    if (input.auth?.botSecrets?.bot_key !== `bot-key-${botId}-secret`) {
      throw new Error('401 unauthorized: invalid bot key')
    }
    const bankId = input.auth?.botConfig?.bank_id
    if (typeof bankId !== 'string' || !bankId.includes(botId)) {
      throw new Error(`403 forbidden: bank is not bound to bot ${botId}`)
    }
    return bankId
  }

  const provider: MemoryProvider = {
    descriptor: {
      id: 'fake-mem',
      pluginId: 'fake.memory',
      name: 'Fake Memory',
      version: '1.0.0',
      summary: 'Generic test memory provider',
      capabilities: {
        autoInject: true,
        autoRetain: true,
        sharedKnowledgeBase: false,
        autoProvisionBotKey: true,
        ...options?.capabilities
      },
      adminConfigSchema: [
        { key: 'endpoint', label: 'Endpoint', type: 'url', required: true },
        { key: 'root_key', label: 'Root Key', type: 'string', secret: true, required: true }
      ],
      botConfigSchema: [
        { key: 'bank_id', label: 'Bank ID', type: 'string', uniquePerBot: true },
        { key: 'bot_key', label: 'Bot Key', type: 'string', secret: true }
      ]
    },
    getStatus: async (input) => statusHandler(input),
    describeScopes: async () => [],
    provisionBotKey: async (input) => {
      provisionCalls.push(input)
      return provisionHandler(input)
    },
    recall: async (input) => {
      const bankId = bankFor(input)
      const items = (banks.get(bankId) ?? [])
        .filter((entry) => entry.content.includes(input.query))
        .map((entry) => ({ id: entry.id, content: entry.content, score: 1 }))
      return { items, formattedContext: items.map((item) => item.content).join('\n') }
    },
    write: async (input) => {
      const bankId = bankFor(input)
      const id = `rec-${++nextId}`
      const list = banks.get(bankId) ?? []
      list.push({ id, content: input.content })
      banks.set(bankId, list)
      return { ok: true, id }
    },
    forget: async () => ({ ok: true, removedCount: 0 })
  }
  return {
    provider,
    banks,
    provisionCalls,
    setStatus: (handler: typeof statusHandler) => {
      statusHandler = handler
    },
    setProvision: (handler: typeof provisionHandler) => {
      provisionHandler = handler
    }
  }
}

async function seedAdminConfig(call: ReturnType<typeof makeHarness>['call']): Promise<void> {
  const res = await call('memoryProviders.updateAdminConfig', {
    providerId: 'fake-mem',
    adminConfig: { endpoint: 'https://fake-memory.example.test', root_key: ADMIN_SECRET }
  })
  expect(res.ok).toBe(true)
}

function makeLegacyPluginHost() {
  const legacyDescriptor = {
    id: 'legacy-mem',
    pluginId: 'legacy.memory',
    name: 'Legacy Memory',
    version: '1.0.0',
    summary: 'Legacy provider without capabilities',
    capabilities: {
      autoInject: true,
      autoRetain: true,
      sharedKnowledgeBase: false,
      autoProvisionBotKey: false
    },
    adminConfigSchema: [],
    botConfigSchema: []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies only the fields consumed by the registry under test
  const discovered = {
    pluginKey: 'legacy.memory',
    manifest: {
      version: '1.0.0',
      description: 'Legacy provider',
      contributes: { memoryProviders: [{ id: 'legacy-mem', name: 'Legacy Memory' }] }
    }
  } as unknown as DiscoveredPlugin
  const workerCalls: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake worker handle implements only the methods invoked by the provider proxy
  const handle = {
    callMemoryProvider: async (_providerId: string, method: string) => {
      workerCalls.push(method)
      if (method === 'getDescriptor') {
        return legacyDescriptor
      }
      if (method === 'getStatus') {
        return { ok: true, state: 'connected', message: 'legacy connected' }
      }
      throw new Error(`memory provider legacy-mem does not support ${method}`)
    }
  } as unknown as PluginWorkerHandle
  const host: MemoryProviderPluginHost = {
    getDiscovered: () => [discovered],
    isApprovedPlugin: (plugin) => plugin === discovered,
    ensureWorker: async () => handle,
    workerState: () => ({ state: 'running', restarts: 0 }),
    onChanged: () => () => {}
  }
  return { host, workerCalls, discovered }
}

describe('memory provider diagnostics and authorized bot initialization', () => {
  const tempDirs: string[] = []
  let resetStore: (() => void) | null = null

  afterEach(async () => {
    resetStore?.()
    resetStore = null
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  const setup = async (bots: Bot[]) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-init-'))
    tempDirs.push(dir)
    resetStore = installFakeEncryptedSecretStore()
    const harness = makeHarness(dir, bots)
    const fake = makeFakeProvider()
    harness.memoryProviders.registry.registerProvider(fake.provider)
    await seedAdminConfig(harness.call)
    return { ...harness, dir, fake }
  }

  it('initializes every authorized bot once with trusted identity, isolated banks and idempotent retries', async () => {
    const bots: Bot[] = [
      makeBot({
        id: 'bot-a',
        name: 'Bot Alpha',
        folder: 'alpha',
        folderWorkspaceId: 'ws-alpha',
        externalMemory: { on: true, providerId: 'fake-mem', botConfig: { shared: 'keep' } }
      }),
      makeBot({
        id: 'bot-b',
        name: 'Bot Beta',
        folder: 'beta',
        folderWorkspaceId: 'ws-beta',
        externalMemory: { on: true, providerId: 'fake-mem' }
      }),
      makeBot({
        id: 'bot-c',
        name: 'Bot Gamma',
        folder: 'gamma',
        folderWorkspaceId: 'ws-gamma',
        externalMemory: { on: true, providerId: 'other-mem' }
      }),
      makeBot({
        id: 'bot-d',
        name: 'Bot Delta',
        folder: 'delta',
        folderWorkspaceId: 'ws-delta',
        externalMemory: { on: false, providerId: 'fake-mem' }
      })
    ]
    const { call, memoryProviders, botsList, fake } = await setup(bots)

    const cliAttempt = await call(
      'memoryProviders.initializeAuthorizedBots',
      { providerId: 'fake-mem' },
      LOCAL_CLI_RPC_CALLER
    )
    expect(cliAttempt.ok).toBe(false)
    expect(fake.provisionCalls).toHaveLength(0)

    const res = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'fake-mem'
    })
    const body = expectResult<{
      supported: boolean
      capabilitiesDeclared: boolean
      results: { botId: string; botName: string; status: string; configuredKeys: string[] }[]
      summary: { total: number; provisioned: number; alreadyInitialized: number; failed: number }
    }>(res)
    expect(body.supported).toBe(true)
    expect(body.capabilitiesDeclared).toBe(true)
    expect(body.summary).toEqual({ total: 2, provisioned: 2, alreadyInitialized: 0, failed: 0 })
    expect(body.results.map((r) => r.botId)).toEqual(['bot-a', 'bot-b'])
    expect(body.results.map((r) => r.status)).toEqual(['provisioned', 'provisioned'])
    expect(JSON.stringify(res)).not.toContain(ADMIN_SECRET)
    expect(JSON.stringify(res)).not.toContain('bot-key-')

    expect(fake.provisionCalls.map((c) => c.botId)).toEqual(['bot-a', 'bot-b'])
    for (const callInput of fake.provisionCalls) {
      expect(callInput.authorization).toEqual({
        granted: true,
        operation: 'provisionBotKey',
        caller: 'host-owner',
        scope: 'authorized-bot-batch',
        providerId: 'fake-mem',
        botId: callInput.botId
      })
    }
    expect(JSON.stringify(botsList)).not.toContain(ADMIN_SECRET)
    expect(JSON.stringify(botsList)).not.toContain('bot-key-')
    expect(botsList[0].externalMemory).toEqual({
      on: true,
      providerId: 'fake-mem',
      botConfig: { shared: 'keep', bank_id: 'bank-bot-a' }
    })
    expect(botsList[1].externalMemory).toEqual({
      on: true,
      providerId: 'fake-mem',
      botConfig: { bank_id: 'bank-bot-b' }
    })
    expect(botsList[2].externalMemory).toEqual({ on: true, providerId: 'other-mem' })
    expect(botsList[3].externalMemory).toEqual({ on: false, providerId: 'fake-mem' })
    expect(
      await memoryProviders.credentialStore.getBotSecretsInternal('bot-a', 'fake-mem')
    ).toEqual({ bot_key: 'bot-key-bot-a-secret' })
    expect(
      await memoryProviders.credentialStore.getBotSecretsInternal('bot-b', 'fake-mem')
    ).toEqual({ bot_key: 'bot-key-bot-b-secret' })
    expect(
      await memoryProviders.credentialStore.getBotSecretsInternal('bot-c', 'fake-mem')
    ).toEqual({})

    // Each simulated bot reads and writes only its own unique marker through its own bank and key.
    for (const [botId, marker] of [
      ['bot-a', 'alpha-unique-marker-2f3e'],
      ['bot-b', 'beta-unique-marker-9c1d']
    ] as const) {
      const { ctx } = await memoryProviders.resolveBotScope({ botId })
      const auth = await memoryProviders.registry.resolveAuthFor('fake-mem', botId)
      const botConfig = botsList.find((b) => b.id === botId)?.externalMemory?.botConfig ?? {}
      await fake.provider.write({ ctx, content: marker, auth: { ...auth, botConfig } })
    }
    expect([...fake.banks.keys()].sort()).toEqual(['bank-bot-a', 'bank-bot-b'])

    const recallA = await call('memoryProviders.testRecall', {
      botId: 'bot-a',
      query: 'alpha-unique-marker'
    })
    expect(recallA.ok).toBe(true)
    expect(JSON.stringify(recallA)).toContain('alpha-unique-marker-2f3e')
    expect(JSON.stringify(recallA)).not.toContain('beta-unique-marker-9c1d')
    expect(JSON.stringify(recallA)).not.toContain('bot-key-')
    expect(JSON.stringify(recallA)).not.toContain(ADMIN_SECRET)

    const recallB = await call('memoryProviders.testRecall', {
      botId: 'bot-b',
      query: 'beta-unique-marker'
    })
    expect(recallB.ok).toBe(true)
    expect(JSON.stringify(recallB)).toContain('beta-unique-marker-9c1d')
    expect(JSON.stringify(recallB)).not.toContain('alpha-unique-marker-2f3e')

    const crossQuery = await call('memoryProviders.testRecall', {
      botId: 'bot-a',
      query: 'beta-unique-marker'
    })
    expect(crossQuery.ok).toBe(true)
    expect(JSON.stringify(crossQuery)).not.toContain('beta-unique-marker-9c1d')

    // Running initialization again does not re-provision bots that already have bot secrets.
    const again = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'fake-mem'
    })
    expect(fake.provisionCalls).toHaveLength(2)
    expect(expectOk(again).result).toMatchObject({
      supported: true,
      results: [
        { botId: 'bot-a', status: 'already_initialized' },
        { botId: 'bot-b', status: 'already_initialized' }
      ],
      summary: { total: 2, provisioned: 0, alreadyInitialized: 2, failed: 0 }
    })
  })

  it('reports partial failures, redacts failure messages, and safely retries only failed bots', async () => {
    const bots: Bot[] = [
      makeBot({
        id: 'bot-a',
        name: 'Bot Alpha',
        folder: 'alpha',
        folderWorkspaceId: 'ws-alpha',
        externalMemory: { on: true, providerId: 'fake-mem' }
      }),
      makeBot({
        id: 'bot-b',
        name: 'Bot Beta',
        folder: 'beta',
        folderWorkspaceId: 'ws-beta',
        externalMemory: { on: true, providerId: 'fake-mem' }
      }),
      makeBot({
        id: 'bot-c',
        name: 'Bot Gamma',
        folder: 'gamma',
        folderWorkspaceId: 'ws-gamma'
      })
    ]
    const { call, fake, botsList } = await setup(bots)
    fake.setProvision((input) => {
      if (input.botId === 'bot-b') {
        throw new Error(`503 service unavailable for ${input.botId} with ${ADMIN_SECRET}`)
      }
      return {
        botSecrets: { bot_key: `bot-key-${input.botId}-secret` },
        botConfig: { bank_id: `bank-${input.botId}` }
      }
    })

    const first = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'fake-mem'
    })
    expect(JSON.stringify(first)).not.toContain(ADMIN_SECRET)
    expect(expectOk(first).result).toMatchObject({
      supported: true,
      results: [
        { botId: 'bot-a', botName: 'Bot Alpha', status: 'provisioned', retryable: false },
        {
          botId: 'bot-b',
          botName: 'Bot Beta',
          status: 'failed',
          failureKind: 'unreachable',
          retryable: true
        }
      ],
      summary: { total: 2, provisioned: 1, alreadyInitialized: 0, failed: 1 }
    })
    const failedResult = expectResult<{ results: { botId: string; message?: string }[] }>(first)
      .results[1]
    expect(failedResult.message).toContain('[redacted]')
    expect(failedResult.message).not.toContain(ADMIN_SECRET)

    const unauthorized = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'fake-mem',
      botIds: ['bot-c']
    })
    expect(unauthorized.ok).toBe(false)
    expect(JSON.stringify(unauthorized)).toContain('bot-c')
    expect(JSON.stringify(unauthorized)).toContain('not authorized')
    expect(fake.provisionCalls).toHaveLength(2)
    expect(botsList[1].externalMemory?.botConfig).toBeUndefined()

    fake.setProvision((input) => ({
      botSecrets: { bot_key: `bot-key-${input.botId}-secret` },
      botConfig: { bank_id: `bank-${input.botId}` }
    }))
    const retry = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'fake-mem',
      botIds: ['bot-b']
    })
    expect(expectOk(retry).result).toMatchObject({
      supported: true,
      results: [{ botId: 'bot-b', botName: 'Bot Beta', status: 'provisioned' }],
      summary: { total: 1, provisioned: 1, alreadyInitialized: 0, failed: 0 }
    })
    expect(fake.provisionCalls.map((c) => c.botId)).toEqual(['bot-a', 'bot-b', 'bot-b'])
    expect(botsList[1].externalMemory?.botConfig).toEqual({ bank_id: 'bank-bot-b' })
  })

  it('detects missing capabilities and legacy plugins, classifies diagnose outcomes and sanitizes secrets', async () => {
    const bots: Bot[] = [
      makeBot({
        id: 'bot-a',
        name: 'Bot Alpha',
        folder: 'alpha',
        folderWorkspaceId: 'ws-alpha',
        externalMemory: { on: true, providerId: 'fake-mem' }
      }),
      makeBot({
        id: 'bot-legacy',
        name: 'Legacy Bot',
        folder: 'legacy',
        folderWorkspaceId: 'ws-legacy',
        externalMemory: { on: true, providerId: 'legacy-mem' }
      })
    ]
    const { call, memoryProviders, fake } = await setup(bots)

    const healthy = await call('memoryProviders.diagnose', { providerId: 'fake-mem' })
    expect(expectOk(healthy).result).toMatchObject({
      providerId: 'fake-mem',
      enabled: true,
      classification: 'healthy',
      capabilities: {
        declared: true,
        supported: ['autoInject', 'autoRetain', 'autoProvisionBotKey']
      }
    })

    fake.setStatus(() => ({
      ok: false,
      state: 'error',
      message: `401 Unauthorized: invalid api key ${ADMIN_SECRET}`,
      failureKind: 'invalid_credentials',
      details: {
        root_key: ADMIN_SECRET,
        bot_key: 'bot-key-leak',
        note: `rejected credential ${ADMIN_SECRET}`,
        nested: { root_key: ADMIN_SECRET }
      }
    }))
    const invalid = await call('memoryProviders.diagnose', { providerId: 'fake-mem' })
    expect(expectOk(invalid).result).toMatchObject({
      classification: 'invalid_credentials',
      status: { ok: false, state: 'error' }
    })
    const invalidText = JSON.stringify(invalid)
    expect(invalidText).not.toContain(ADMIN_SECRET)
    expect(invalidText).not.toContain('bot-key-leak')
    const invalidDetails = expectResult<{ status: { details?: Record<string, unknown> } }>(invalid)
      .status.details
    expect(invalidDetails?.root_key).toBeUndefined()
    expect(invalidDetails?.bot_key).toBeUndefined()
    expect(invalidDetails?.note).toBe('rejected credential [redacted]')
    expect(
      isRecord(invalidDetails?.nested) ? invalidDetails.nested.root_key : undefined
    ).toBeUndefined()

    fake.setStatus(() => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:9999')
    })
    const unreachable = await call('memoryProviders.diagnose', { providerId: 'fake-mem' })
    expect(expectOk(unreachable).result).toMatchObject({ classification: 'unreachable' })
    expect(expectResult<{ status: { message?: string } }>(unreachable).status.message).toContain(
      'ECONNREFUSED'
    )

    fake.setStatus(() => ({ ok: false, state: 'unconfigured', message: 'no endpoint' }))
    const unconfigured = await call('memoryProviders.diagnose', { providerId: 'fake-mem' })
    expect(expectOk(unconfigured).result).toMatchObject({ classification: 'unconfigured' })

    fake.setStatus(() => ({ ok: true, state: 'degraded', message: 'limited backend' }))
    const degraded = await call('memoryProviders.diagnose', { providerId: 'fake-mem' })
    expect(expectOk(degraded).result).toMatchObject({ classification: 'degraded' })

    // Provider without autoProvisionBotKey: batch initialization reports unsupported and does nothing.
    memoryProviders.registry.unregisterProvider('fake-mem')
    const noProvision: MemoryProvider = {
      ...fake.provider,
      descriptor: {
        ...fake.provider.descriptor,
        id: 'no-provision-mem',
        capabilities: {
          autoInject: true,
          autoRetain: true,
          sharedKnowledgeBase: false,
          autoProvisionBotKey: false
        }
      },
      provisionBotKey: undefined
    }
    memoryProviders.registry.registerProvider(noProvision)
    const unsupported = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'no-provision-mem'
    })
    expect(expectOk(unsupported).result).toMatchObject({
      providerId: 'no-provision-mem',
      supported: false,
      capabilitiesDeclared: true,
      results: [],
      summary: { total: 0, provisioned: 0, alreadyInitialized: 0, failed: 0 }
    })
    const directProvision = await call('memoryProviders.provisionBotKey', {
      botId: 'bot-a',
      providerId: 'no-provision-mem'
    })
    expect(directProvision.ok).toBe(false)
    expect(JSON.stringify(directProvision)).toContain(
      'does not support automatic bot key provisioning'
    )

    // Legacy plugin contribution without a capabilities block is recognized but not auto-provisioned.
    const legacy = makeLegacyPluginHost()
    memoryProviders.registry.bindPluginService(legacy.host)
    const listed = await call('memoryProviders.list', {})
    const providers = expectResult<{
      providers: { descriptor: { id: string }; capabilitiesDeclared: boolean }[]
    }>(listed).providers
    expect(providers.find((p) => p.descriptor.id === 'legacy-mem')?.capabilitiesDeclared).toBe(
      false
    )
    expect(
      providers.find((p) => p.descriptor.id === 'no-provision-mem')?.capabilitiesDeclared
    ).toBe(true)

    const legacyDiagnose = await call('memoryProviders.diagnose', { providerId: 'legacy-mem' })
    expect(expectOk(legacyDiagnose).result).toMatchObject({
      providerId: 'legacy-mem',
      classification: 'missing_capability',
      capabilities: { declared: false, supported: ['autoInject', 'autoRetain'] }
    })
    const legacyInit = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'legacy-mem'
    })
    expect(expectOk(legacyInit).result).toMatchObject({
      providerId: 'legacy-mem',
      supported: false,
      capabilitiesDeclared: false,
      results: []
    })
    expect(legacy.workerCalls).not.toContain('provisionBotKey')
  })

  it('onboards explicitly selected bots without touching other bots or explicit selections of other providers', async () => {
    const bots: Bot[] = [
      makeBot({
        id: 'bot-new',
        name: 'New Bot',
        folder: 'new',
        folderWorkspaceId: 'ws-new'
      }),
      makeBot({
        id: 'bot-authorized',
        name: 'Existing Bot',
        folder: 'authorized',
        folderWorkspaceId: 'ws-authorized',
        externalMemory: { on: true, providerId: 'fake-mem' }
      }),
      makeBot({
        id: 'bot-other',
        name: 'Other Provider Bot',
        folder: 'other',
        folderWorkspaceId: 'ws-other',
        externalMemory: { on: true, providerId: 'other-mem' }
      }),
      makeBot({
        id: 'bot-untouched',
        name: 'Untouched Bot',
        folder: 'untouched',
        folderWorkspaceId: 'ws-untouched'
      })
    ]
    const { call, botsList, fake, memoryProviders } = await setup(bots)

    const both = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'fake-mem',
      botIds: ['bot-new'],
      selectedBotIds: ['bot-new']
    })
    expect(both.ok).toBe(false)
    expect(JSON.stringify(both)).toContain('Provide either botIds or selectedBotIds, not both')

    const missing = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'fake-mem',
      selectedBotIds: ['bot-does-not-exist']
    })
    expect(missing.ok).toBe(false)
    expect(JSON.stringify(missing)).toContain('Bots not found')

    const conflicting = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'fake-mem',
      selectedBotIds: ['bot-other']
    })
    expect(conflicting.ok).toBe(false)
    expect(JSON.stringify(conflicting)).toContain('bound to another memory provider')
    expect(fake.provisionCalls).toHaveLength(0)

    fake.setProvision(() => {
      throw new Error('503 service unavailable: provisioning down')
    })
    const failedAttempt = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'fake-mem',
      selectedBotIds: ['bot-new']
    })
    expect(expectOk(failedAttempt).result).toMatchObject({
      results: [
        {
          botId: 'bot-new',
          status: 'failed',
          failureKind: 'unreachable',
          authorization: 'explicitly_selected'
        }
      ],
      summary: { total: 1, provisioned: 0, alreadyInitialized: 0, failed: 1 }
    })
    expect(botsList[0].externalMemory).toBeUndefined()
    expect(
      await memoryProviders.credentialStore.getBotSecretsInternal('bot-new', 'fake-mem')
    ).toEqual({})

    fake.setProvision((input) => ({
      botSecrets: { bot_key: `bot-key-${input.botId}-secret` },
      botConfig: { bank_id: `bank-${input.botId}` }
    }))
    const res = await call('memoryProviders.initializeAuthorizedBots', {
      providerId: 'fake-mem',
      selectedBotIds: ['bot-new', 'bot-authorized']
    })
    expect(expectOk(res).result).toMatchObject({
      supported: true,
      capabilitiesDeclared: true,
      results: [
        {
          botId: 'bot-new',
          status: 'provisioned',
          authorization: 'explicitly_selected'
        },
        {
          botId: 'bot-authorized',
          status: 'provisioned',
          authorization: 'previously_authorized'
        }
      ],
      summary: { total: 2, provisioned: 2, alreadyInitialized: 0, failed: 0 }
    })
    expect(fake.provisionCalls.map((callInput) => callInput.botId)).toEqual([
      'bot-new',
      'bot-new',
      'bot-authorized'
    ])
    expect(fake.provisionCalls[1].authorization).toEqual({
      granted: true,
      operation: 'provisionBotKey',
      caller: 'host-owner',
      scope: 'authorized-bot-batch',
      providerId: 'fake-mem',
      botId: 'bot-new',
      selection: 'explicitly_selected'
    })
    expect(fake.provisionCalls[2].authorization).not.toHaveProperty('selection')
    expect(botsList[0].externalMemory).toEqual({
      on: true,
      providerId: 'fake-mem',
      botConfig: { bank_id: 'bank-bot-new' }
    })
    expect(botsList[1].externalMemory?.on).toBe(true)
    expect(botsList[2].externalMemory).toEqual({ on: true, providerId: 'other-mem' })
    expect(botsList[3].externalMemory).toBeUndefined()
    expect(
      await memoryProviders.credentialStore.getBotSecretsInternal('bot-new', 'fake-mem')
    ).toEqual({ bot_key: 'bot-key-bot-new-secret' })
  })
})
