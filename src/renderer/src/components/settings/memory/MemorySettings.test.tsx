// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  MemoryScopeBinding,
  PublicMemoryProviderInfo
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { BotExternalMemoryPage } from '@/components/bots/settings-view/BotExternalMemoryPage'
import { BotMemoryConfigEditor } from './BotMemoryConfigEditor'
import { BotMemoryScopeGrid } from './BotMemoryScopeGrid'
import { MemoryPluginsSection } from './MemoryPluginsSection'

const { callRuntimeRpcMock, hostBotsRef, refreshBotHostMock } = vi.hoisted(() => {
  const bots: Bot[] = []
  return {
    callRuntimeRpcMock: vi.fn(),
    hostBotsRef: { current: bots },
    refreshBotHostMock: vi.fn(async () => {})
  }
})

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

vi.mock('@/lib/bot-catalog', () => ({
  useHostBots: () => hostBotsRef.current,
  refreshBotHost: () => refreshBotHostMock()
}))

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-alpha',
    name: 'Alpha',
    hostId: 'local',
    folder: 'alpha',
    folderWorkspaceId: 'folder-alpha',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides
  }
}

function makeProvider(overrides: Partial<PublicMemoryProviderInfo> = {}): PublicMemoryProviderInfo {
  return {
    descriptor: {
      id: 'acme-mem',
      pluginId: 'acme.memory',
      name: 'Acme Memory',
      version: '2.1.0',
      summary: 'Schema-driven external memory backend',
      capabilities: {
        autoInject: true,
        autoRetain: true,
        sharedKnowledgeBase: true,
        autoProvisionBotKey: true
      },
      adminConfigSchema: [
        { key: 'endpoint', label: 'Service URL', type: 'url', required: true },
        { key: 'root_key', label: 'Root Key', type: 'string', secret: true, required: true },
        { key: 'tlsVerify', label: 'Verify TLS', type: 'boolean', defaultValue: true },
        {
          key: 'tier',
          label: 'Storage Tier',
          type: 'select',
          defaultValue: 'standard',
          options: [
            { value: 'standard', label: 'Standard' },
            { value: 'archive', label: 'Archive' }
          ]
        }
      ],
      botConfigSchema: [
        { key: 'namespace', label: 'Namespace', type: 'string', defaultValue: 'default' },
        { key: 'bot_key', label: 'Bot Key', type: 'string', secret: true }
      ]
    },
    enabled: true,
    adminConfig: { endpoint: 'https://memory.example.test', tlsVerify: true, tier: 'standard' },
    adminSecretConfigured: { root_key: true },
    botSecretConfigured: { bot_key: false },
    workerState: 'running',
    pluginKey: 'acme.memory',
    recallTimeoutMs: 5000,
    retainTimeoutMs: 15000,
    ...overrides
  }
}

beforeEach(() => {
  callRuntimeRpcMock.mockReset()
  refreshBotHostMock.mockReset()
  hostBotsRef.current = [makeBot()]
})

afterEach(() => {
  cleanup()
})

describe('MemoryPluginsSection dynamic schema and empty state', () => {
  it('renders clear empty-state guidance when no memory plugins are installed', async () => {
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'memoryProviders.getDelegation') {
        return { delegateBotId: null, allowedOperations: [] }
      }
      return {}
    })

    render(
      <MemoryPluginsSection
        target={LOCAL_TARGET}
        providers={[]}
        loading={false}
        error={null}
        onRefresh={async () => {}}
      />
    )

    expect(screen.getByTestId('memory-plugins-empty-state')).toBeTruthy()
    expect(screen.getByText('No memory plugins installed')).toBeTruthy()
  })

  it('renders adminConfigSchema dynamically, masks Keychain secrets, and routes secrets separately on save', async () => {
    const provider = makeProvider()
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'memoryProviders.getDelegation') {
        return { delegateBotId: null, allowedOperations: ['provisionBotKey'] }
      }
      if (method === 'memoryProviders.updateAdminConfig') {
        return { provider }
      }
      return {}
    })

    const onRefresh = vi.fn(async () => {})
    render(
      <MemoryPluginsSection
        target={LOCAL_TARGET}
        providers={[provider]}
        loading={false}
        error={null}
        onRefresh={onRefresh}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: /Acme Memory/i }))

    const urlInput = screen.getByLabelText<HTMLInputElement>(/Service URL/i)
    const secretInput = screen.getByLabelText<HTMLInputElement>(/Root Key/i)
    const boolSwitch = screen.getByRole('switch', { name: /Verify TLS/i })

    expect(urlInput.value).toBe('https://memory.example.test')
    expect(secretInput.value).toBe('')
    expect(secretInput.type).toBe('password')
    expect(screen.getByText('Keychain')).toBeTruthy()
    expect(boolSwitch.getAttribute('aria-checked')).toBe('true')

    fireEvent.change(urlInput, { target: { value: 'https://memory-next.example.test' } })
    fireEvent.change(secretInput, { target: { value: 'rk_new_secret_123' } })
    fireEvent.click(boolSwitch)
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }))

    await waitFor(() => {
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        LOCAL_TARGET,
        'memoryProviders.updateAdminConfig',
        {
          providerId: 'acme-mem',
          adminConfig: {
            endpoint: 'https://memory-next.example.test',
            tlsVerify: false,
            tier: 'standard'
          },
          secrets: {
            root_key: 'rk_new_secret_123'
          }
        }
      )
    })
  })
})

describe('BotMemoryConfigEditor decoupled switches, capabilities, and empty state', () => {
  it('shows guidance instead of an empty dropdown when no enabled plugins exist', async () => {
    callRuntimeRpcMock.mockResolvedValue({ providers: [] })
    const onOpenGlobalMemory = vi.fn()
    const update = vi.fn(async () => null)

    render(
      <BotMemoryConfigEditor
        bot={makeBot()}
        target={LOCAL_TARGET}
        update={update}
        onOpenGlobalMemory={onOpenGlobalMemory}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('no-enabled-memory-providers')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open Memory Settings' }))
    expect(onOpenGlobalMemory).toHaveBeenCalledTimes(1)
  })

  it('decouples nativeMemory and externalMemory switches across combinations', async () => {
    const provider = makeProvider()
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'memoryProviders.list') {
        return { providers: [provider] }
      }
      if (method === 'memoryProviders.describeBotScopes') {
        return { providerId: 'acme-mem', ctx: {}, scopes: [] }
      }
      return {}
    })

    const update = vi.fn(async () => null)
    const bot = makeBot({
      nativeMemory: undefined,
      externalMemory: { on: false, providerId: 'acme-mem' }
    })

    render(<BotMemoryConfigEditor bot={bot} target={LOCAL_TARGET} update={update} />)

    const nativeSwitch = screen.getByRole('switch', {
      name: 'Native memory (local MEMORY.md)'
    })
    const externalSwitch = screen.getByRole('switch', { name: 'External memory' })

    expect(nativeSwitch.getAttribute('aria-checked')).toBe('true')
    expect(externalSwitch.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(nativeSwitch)
    await waitFor(() => {
      expect(update).toHaveBeenCalledWith({ nativeMemory: { on: false } })
    })

    fireEvent.click(externalSwitch)
    await waitFor(() => {
      expect(update).toHaveBeenCalledWith({
        externalMemory: {
          on: true,
          providerId: 'acme-mem',
          autoInjectMode: 'auto'
        }
      })
    })
  })

  it('hides auto-provision when capability is false, saves bot_key via Keychain RPC, and never exposes root_key', async () => {
    const provider = makeProvider({
      descriptor: {
        ...makeProvider().descriptor,
        capabilities: {
          autoInject: true,
          autoRetain: true,
          sharedKnowledgeBase: false,
          autoProvisionBotKey: false
        }
      }
    })
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'memoryProviders.list') {
        return { providers: [provider] }
      }
      if (method === 'memoryProviders.describeBotScopes') {
        return { providerId: 'acme-mem', ctx: {}, scopes: [] }
      }
      if (method === 'memoryProviders.updateBotSecrets') {
        return {
          botId: 'bot-alpha',
          providerId: 'acme-mem',
          botSecretConfigured: { bot_key: true }
        }
      }
      return {}
    })

    const update = vi.fn(async () => makeBot())
    const bot = makeBot({
      externalMemory: {
        on: true,
        providerId: 'acme-mem',
        autoInjectMode: 'auto',
        botConfig: { namespace: 'team-a' }
      }
    })

    render(<BotMemoryConfigEditor bot={bot} target={LOCAL_TARGET} update={update} />)

    await waitFor(() => {
      expect(screen.getByLabelText(/Bot Key/i)).toBeTruthy()
    })

    expect(screen.queryByText(/Root Key/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /Auto-provision bot key/i })).toBeNull()

    fireEvent.change(screen.getByLabelText(/Bot Key/i), {
      target: { value: 'bk_manual_secret_99' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }))

    await waitFor(() => {
      expect(update).toHaveBeenCalledWith({
        externalMemory: {
          on: true,
          providerId: 'acme-mem',
          autoInjectMode: 'auto',
          botConfig: { namespace: 'team-a' }
        }
      })
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        LOCAL_TARGET,
        'memoryProviders.updateBotSecrets',
        {
          botId: 'bot-alpha',
          providerId: 'acme-mem',
          secrets: { bot_key: 'bk_manual_secret_99' }
        }
      )
    })
  })

  it('shows auto-provision button when capability is true and supports recall self-test on Bot subpage', async () => {
    const provider = makeProvider()
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'memoryProviders.list') {
        return { providers: [provider] }
      }
      if (method === 'memoryProviders.describeBotScopes') {
        return { providerId: 'acme-mem', ctx: {}, scopes: [] }
      }
      if (method === 'memoryProviders.provisionBotKey') {
        return {
          botId: 'bot-alpha',
          providerId: 'acme-mem',
          provisioned: true,
          configuredKeys: ['bot_key']
        }
      }
      if (method === 'memoryProviders.testRecall') {
        return {
          providerId: 'acme-mem',
          ctx: {},
          tookMs: 14,
          items: [
            {
              id: 'hit-1',
              content: 'Deploy freeze starts Friday at 5pm',
              scope: 'project-shared',
              score: 0.92
            }
          ]
        }
      }
      return {}
    })

    const update = vi.fn(async () => null)
    const bot = makeBot({
      externalMemory: { on: true, providerId: 'acme-mem', autoInjectMode: 'auto' }
    })

    render(<BotExternalMemoryPage bot={bot} update={update} />)

    const provisionBtn = await screen.findByRole('button', { name: 'Auto-provision bot key' })
    fireEvent.click(provisionBtn)

    await waitFor(() => {
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        LOCAL_TARGET,
        'memoryProviders.provisionBotKey',
        { botId: 'bot-alpha', providerId: 'acme-mem', rotate: false }
      )
    })

    fireEvent.change(screen.getByPlaceholderText('Enter keywords to test memory recall…'), {
      target: { value: 'deploy freeze' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Test recall' }))

    await waitFor(() => {
      expect(screen.getByText('Deploy freeze starts Friday at 5pm')).toBeTruthy()
      expect(screen.getByText('project-shared')).toBeTruthy()
    })
  })

  it('supports dynamic bank options, custom value entry, duplicate binding warning, and re-provisioning', async () => {
    const provider = makeProvider({
      descriptor: {
        ...makeProvider().descriptor,
        botConfigSchema: [
          {
            key: 'memoryBankId',
            label: 'Target Memory Bank ID',
            type: 'string',
            dynamicOptions: true,
            allowCustomValue: true,
            uniquePerBot: true,
            required: false,
            placeholder: 'Auto-create per bot'
          },
          { key: 'bot_key', label: 'Bot Key', type: 'string', secret: true }
        ]
      }
    })

    const peerBot = makeBot({
      id: 'bot-beta',
      name: 'Beta',
      externalMemory: {
        on: true,
        providerId: 'acme-mem',
        autoInjectMode: 'auto',
        botConfig: { memoryBankId: 'shared-legacy-bank' }
      }
    })
    const bot = makeBot({
      externalMemory: {
        on: true,
        providerId: 'acme-mem',
        autoInjectMode: 'auto'
      }
    })
    hostBotsRef.current = [bot, peerBot]

    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'memoryProviders.list') {
        return { providers: [provider] }
      }
      if (method === 'memoryProviders.describeBotScopes') {
        return { providerId: 'acme-mem', ctx: {}, scopes: [] }
      }
      if (method === 'memoryProviders.listFieldOptions') {
        return {
          providerId: 'acme-mem',
          fieldKey: 'memoryBankId',
          options: [
            { value: 'shared-legacy-bank', label: 'Shared Legacy Bank (shared-legacy-bank)' },
            { value: 'custom-bank-2', label: 'custom-bank-2' }
          ]
        }
      }
      if (method === 'memoryProviders.provisionBotKey') {
        return {
          botId: 'bot-alpha',
          providerId: 'acme-mem',
          provisioned: true,
          configuredKeys: ['bot_key']
        }
      }
      return {}
    })

    const update = vi.fn(async (updates) => makeBot({ ...bot, ...updates }))
    render(<BotMemoryConfigEditor bot={bot} target={LOCAL_TARGET} update={update} />)

    const bankInput = await screen.findByLabelText<HTMLInputElement>('Target Memory Bank ID')
    await waitFor(() => {
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        LOCAL_TARGET,
        'memoryProviders.listFieldOptions',
        { providerId: 'acme-mem', fieldKey: 'memoryBankId', botId: 'bot-alpha' }
      )
    })

    // Select an existing bank from the dynamic dropdown -> populates input and shows duplicate warning.
    const combobox = screen.getByRole('combobox', { name: 'Target Memory Bank ID options' })
    fireEvent.click(combobox)
    const option = await screen.findByRole('option', {
      name: 'Shared Legacy Bank (shared-legacy-bank)'
    })
    fireEvent.click(option)
    expect(bankInput.value).toBe('shared-legacy-bank')
    expect(screen.getByRole('status').textContent).toContain('Beta')

    // Typing a custom bank ID and saving updates botConfig and auto-reprovisions botKey.
    fireEvent.change(bankInput, { target: { value: 'manual-archive-bank' } })
    expect(screen.queryByRole('status')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }))

    await waitFor(() => {
      expect(update).toHaveBeenCalledWith({
        externalMemory: {
          on: true,
          providerId: 'acme-mem',
          autoInjectMode: 'auto',
          botConfig: { memoryBankId: 'manual-archive-bank' }
        }
      })
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        LOCAL_TARGET,
        'memoryProviders.provisionBotKey',
        { botId: 'bot-alpha', providerId: 'acme-mem', rotate: false }
      )
    })
  })

  it('degrades gracefully to manual input when listFieldOptions fails', async () => {
    const provider = makeProvider({
      descriptor: {
        ...makeProvider().descriptor,
        botConfigSchema: [
          {
            key: 'memoryBankId',
            label: 'Target Memory Bank ID',
            type: 'string',
            dynamicOptions: true,
            allowCustomValue: true,
            uniquePerBot: true,
            required: false
          }
        ]
      }
    })
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'memoryProviders.list') {
        return { providers: [provider] }
      }
      if (method === 'memoryProviders.describeBotScopes') {
        return { providerId: 'acme-mem', ctx: {}, scopes: [] }
      }
      if (method === 'memoryProviders.listFieldOptions') {
        throw new Error('Backend unreachable')
      }
      return {}
    })

    const update = vi.fn(async () => makeBot())
    const bot = makeBot({
      externalMemory: { on: true, providerId: 'acme-mem', autoInjectMode: 'auto' }
    })

    render(<BotMemoryConfigEditor bot={bot} target={LOCAL_TARGET} update={update} />)

    const bankInput = await screen.findByLabelText('Target Memory Bank ID')
    fireEvent.change(bankInput, { target: { value: 'offline-manual-bank' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }))

    await waitFor(() => {
      expect(update).toHaveBeenCalledWith({
        externalMemory: {
          on: true,
          providerId: 'acme-mem',
          autoInjectMode: 'auto',
          botConfig: { memoryBankId: 'offline-manual-bank' }
        }
      })
    })
  })
})

describe('BotMemoryScopeGrid dynamic scope count rendering', () => {
  const sampleScopes: MemoryScopeBinding[] = [
    {
      id: 'bot-private',
      label: 'Bot Private',
      permission: 'rw',
      location: 'vault/bot-alpha',
      description: 'Private memory'
    },
    {
      id: 'bot-project',
      label: 'Bot Project',
      permission: 'local',
      location: 'local/proj',
      description: 'Project notes'
    },
    {
      id: 'project-shared',
      label: 'Project Shared',
      permission: 'ro',
      location: 'kb/proj',
      description: 'Shared KB'
    },
    {
      id: 'session-scratch',
      label: 'Session Scratch',
      permission: 'none',
      location: 'ephemeral',
      description: 'Disabled scratch'
    }
  ]

  it('renders 1 scope card when plugin returns 1 scope', async () => {
    callRuntimeRpcMock.mockResolvedValue({
      providerId: 'acme-mem',
      ctx: {},
      scopes: sampleScopes.slice(0, 1)
    })

    render(<BotMemoryScopeGrid target={LOCAL_TARGET} botId="bot-alpha" providerId="acme-mem" />)

    const cards = await screen.findAllByTestId('memory-scope-card')
    expect(cards).toHaveLength(1)
    expect(screen.getByText('RW')).toBeTruthy()
  })

  it('renders 3 scope cards when plugin returns 3 scopes', async () => {
    callRuntimeRpcMock.mockResolvedValue({
      providerId: 'acme-mem',
      ctx: {},
      scopes: sampleScopes.slice(0, 3)
    })

    render(<BotMemoryScopeGrid target={LOCAL_TARGET} botId="bot-alpha" providerId="acme-mem" />)

    const cards = await screen.findAllByTestId('memory-scope-card')
    expect(cards).toHaveLength(3)
  })

  it('renders 4 scope cards with all four permission badges (rw, ro, local, none)', async () => {
    callRuntimeRpcMock.mockResolvedValue({
      providerId: 'acme-mem',
      ctx: {},
      scopes: sampleScopes
    })

    render(<BotMemoryScopeGrid target={LOCAL_TARGET} botId="bot-alpha" providerId="acme-mem" />)

    const cards = await screen.findAllByTestId('memory-scope-card')
    expect(cards).toHaveLength(4)
    expect(screen.getByText('RW')).toBeTruthy()
    expect(screen.getByText('RO')).toBeTruthy()
    expect(screen.getByText('Local')).toBeTruthy()
    expect(screen.getByText('None')).toBeTruthy()
  })
})

describe('MemoryPluginsSection capability diagnostics and authorized bot initialization', () => {
  it('labels legacy plugins without declared capabilities and shows classified diagnosis feedback', async () => {
    const base = makeProvider()
    const provider = makeProvider({
      capabilitiesDeclared: false,
      descriptor: {
        ...base.descriptor,
        capabilities: {
          autoInject: true,
          autoRetain: true,
          sharedKnowledgeBase: false,
          autoProvisionBotKey: false
        }
      }
    })
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
      if (method === 'memoryProviders.getDelegation') {
        return { delegateBotId: null, allowedOperations: [] }
      }
      if (method === 'memoryProviders.diagnose') {
        return {
          providerId: 'acme-mem',
          enabled: true,
          status: { ok: true, state: 'connected', message: 'old plugin answered' },
          classification: 'missing_capability',
          capabilities: { declared: false, supported: ['autoInject', 'autoRetain'] }
        }
      }
      return {}
    })

    render(
      <MemoryPluginsSection
        target={LOCAL_TARGET}
        providers={[provider]}
        loading={false}
        error={null}
        onRefresh={async () => {}}
      />
    )

    expect(screen.getByText('Legacy plugin — capabilities not declared')).toBeTruthy()
    expect(screen.queryByText('Auto retain')).toBeNull()
    expect(screen.getByText(/does not declare autoProvisionBotKey/)).toBeTruthy()
    const initializeButton = screen.getByRole<HTMLButtonElement>('button', {
      name: /Initialize authorized bots/
    })
    expect(initializeButton.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Diagnose' }))
    expect(await screen.findByText('Legacy plugin (capabilities not declared)')).toBeTruthy()
    expect(screen.getByText('old plugin answered')).toBeTruthy()
  })

  it('initializes every authorized bot in one action, echoes per-bot results and retries only failed bots', async () => {
    hostBotsRef.current = [
      makeBot({
        id: 'bot-alpha',
        name: 'Alpha',
        externalMemory: { on: true, providerId: 'acme-mem' }
      }),
      makeBot({
        id: 'bot-beta',
        name: 'Beta',
        externalMemory: { on: true, providerId: 'acme-mem' }
      }),
      makeBot({
        id: 'bot-gamma',
        name: 'Gamma',
        externalMemory: { on: true, providerId: 'other-mem' }
      })
    ]
    const initCalls: unknown[] = []
    callRuntimeRpcMock.mockImplementation(
      async (_target: unknown, method: string, params?: unknown) => {
        if (method === 'memoryProviders.getDelegation') {
          return { delegateBotId: null, allowedOperations: [] }
        }
        if (method === 'memoryProviders.initializeAuthorizedBots') {
          initCalls.push(params)
          if (initCalls.length === 1) {
            return {
              providerId: 'acme-mem',
              supported: true,
              capabilitiesDeclared: true,
              results: [
                {
                  botId: 'bot-alpha',
                  botName: 'Alpha',
                  status: 'provisioned',
                  configuredKeys: ['bot_key'],
                  retryable: false
                },
                {
                  botId: 'bot-beta',
                  botName: 'Beta',
                  status: 'failed',
                  failureKind: 'unreachable',
                  message: '503 service unavailable',
                  retryable: true
                }
              ],
              summary: { total: 2, provisioned: 1, alreadyInitialized: 0, failed: 1 }
            }
          }
          return {
            providerId: 'acme-mem',
            supported: true,
            capabilitiesDeclared: true,
            results: [
              {
                botId: 'bot-beta',
                botName: 'Beta',
                status: 'provisioned',
                configuredKeys: ['bot_key'],
                retryable: false
              }
            ],
            summary: { total: 1, provisioned: 1, alreadyInitialized: 0, failed: 0 }
          }
        }
        return {}
      }
    )

    render(
      <MemoryPluginsSection
        target={LOCAL_TARGET}
        providers={[makeProvider()]}
        loading={false}
        error={null}
        onRefresh={async () => {}}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Initialize authorized bots (2)' }))
    expect(await screen.findByText('1 initialized · 0 already initialized · 1 failed')).toBeTruthy()
    expect(screen.getByText('Alpha')).toBeTruthy()
    expect(screen.getByText('Beta')).toBeTruthy()
    expect(screen.getByText('Service unreachable')).toBeTruthy()
    expect(screen.getByText('503 service unavailable')).toBeTruthy()
    expect(initCalls[0]).toEqual({ providerId: 'acme-mem' })

    fireEvent.click(screen.getByRole('button', { name: 'Retry failed bots (1)' }))
    expect(await screen.findByText('1 initialized · 0 already initialized · 0 failed')).toBeTruthy()
    expect(initCalls[1]).toEqual({ providerId: 'acme-mem', botIds: ['bot-beta'] })
  })

  it('onboards explicitly selected bots and leaves bots bound elsewhere unselectable', async () => {
    hostBotsRef.current = [
      makeBot({
        id: 'bot-alpha',
        name: 'Alpha',
        externalMemory: { on: true, providerId: 'acme-mem' }
      }),
      makeBot({
        id: 'bot-beta',
        name: 'Beta',
        externalMemory: { on: false, providerId: 'acme-mem' }
      }),
      makeBot({
        id: 'bot-gamma',
        name: 'Gamma',
        externalMemory: { on: true, providerId: 'other-mem' }
      })
    ]
    const initCalls: { method: string; params: unknown }[] = []
    callRuntimeRpcMock.mockImplementation(
      async (_target: unknown, method: string, params?: unknown) => {
        if (method === 'memoryProviders.getDelegation') {
          return { delegateBotId: null, allowedOperations: [] }
        }
        if (method === 'memoryProviders.initializeAuthorizedBots') {
          initCalls.push({ method, params })
          return {
            providerId: 'acme-mem',
            supported: true,
            capabilitiesDeclared: true,
            results: [
              {
                botId: 'bot-alpha',
                botName: 'Alpha',
                status: 'provisioned',
                configuredKeys: ['bot_key'],
                retryable: false,
                authorization: 'explicitly_selected'
              }
            ],
            summary: { total: 1, provisioned: 1, alreadyInitialized: 0, failed: 0 }
          }
        }
        return {}
      }
    )

    render(
      <MemoryPluginsSection
        target={LOCAL_TARGET}
        providers={[makeProvider()]}
        loading={false}
        error={null}
        onRefresh={async () => {}}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Set up bots…' }))
    expect(screen.getByText(/Not selectable — bound to another provider: Gamma/)).toBeTruthy()
    expect(screen.getByText('Already authorized')).toBeTruthy()
    expect(screen.getByText('Not authorized')).toBeTruthy()

    const confirm = screen.getByRole<HTMLButtonElement>('button', {
      name: /Authorize and initialize selected/
    })
    expect(confirm.disabled).toBe(true)
    fireEvent.click(screen.getByLabelText(/Beta/))
    expect(confirm.disabled).toBe(false)
    fireEvent.click(confirm)
    expect(await screen.findByText('1 initialized · 0 already initialized · 0 failed')).toBeTruthy()
    expect(initCalls).toEqual([
      {
        method: 'memoryProviders.initializeAuthorizedBots',
        params: { providerId: 'acme-mem', selectedBotIds: ['bot-beta'] }
      }
    ])
  })
})
