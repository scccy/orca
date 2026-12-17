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

export function makeFakeProvider(options?: { capabilities?: Partial<MemoryProviderCapabilities> }) {
  const banks = new Map<string, { id: string; content: string }[]>()
  const provisionCalls: MemoryProviderProvisionBotKeyInput[] = []
  const writeCalls: { botId: string; uri?: string; content: string }[] = []
  const recallCalls: { botId: string; query: string }[] = []
  const beforeTurnCalls: string[] = []
  const afterTurnCalls: { botId: string; turnId: string; messageCount: number }[] = []
  let recallMatches = true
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
    getSessionMcpConfig: async () => ({
      transport: 'http',
      url: 'http://fake-memory.example.test/mcp'
    }),
    beforeTurn: async (input) => {
      beforeTurnCalls.push(input.ctx.botId)
      const bankId = bankFor(input)
      const stored = (banks.get(bankId) ?? []).map((entry) => entry.content).join('\n')
      const formattedContext = stored || `external:${input.ctx.botId}`
      return {
        items: [{ id: `ext-${input.ctx.botId}`, content: `external:${input.ctx.botId}`, score: 1 }],
        formattedContext
      }
    },
    afterTurn: async (input) => {
      afterTurnCalls.push({
        botId: input.ctx.botId,
        turnId: input.turnId,
        messageCount: input.messages.length
      })
    },
    provisionBotKey: async (input) => {
      provisionCalls.push(input)
      return provisionHandler(input)
    },
    recall: async (input) => {
      recallCalls.push({ botId: input.ctx.botId, query: input.query })
      const bankId = bankFor(input)
      if (!recallMatches) {
        return { items: [], formattedContext: '' }
      }
      const items = (banks.get(bankId) ?? [])
        .filter((entry) => entry.content.includes(input.query))
        .map((entry) => ({ id: entry.id, content: entry.content, score: 1 }))
      return { items, formattedContext: items.map((item) => item.content).join('\n') }
    },
    write: async (input) => {
      writeCalls.push({
        botId: input.ctx.botId,
        ...(input.uri ? { uri: input.uri } : {}),
        content: input.content
      })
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
    writeCalls,
    recallCalls,
    beforeTurnCalls,
    afterTurnCalls,
    setRecallMatches: (matches: boolean) => {
      recallMatches = matches
    },
    setStatus: (handler: typeof statusHandler) => {
      statusHandler = handler
    },
    setProvision: (handler: typeof provisionHandler) => {
      provisionHandler = handler
    }
  }
}
