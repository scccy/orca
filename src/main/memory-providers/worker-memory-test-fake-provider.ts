import type { MemoryProvider } from '../../shared/memory-providers/memory-provider-interface'
import type {
  MemoryProviderCapabilities,
  MemoryMcpToolOperation,
  MemoryScopeContext
} from '../../shared/memory-providers/memory-provider-schemas'

export type FakeMemoryState = {
  beforeTurn: string[]
  afterTurn: { botId: string; turnId: string; messages: number }[]
  starts: { botId: string; sessionId: string; role: string }[]
  ends: { botId: string; sessionId: string; role: string }[]
  ctxs: {
    stage: 'start' | 'end' | 'beforeTurn' | 'afterTurn' | 'mcpConfig'
    ctx: MemoryScopeContext
  }[]
  directRecall: number
  directWrite: number
  failBeforeTurn: boolean
  failAfterTurn: boolean
  kbLinks: Set<string> | null
}

export function createFakeMemoryProvider(input: {
  state: FakeMemoryState
  upstreamUrl: string
  capabilities?: Partial<MemoryProviderCapabilities>
  providerId?: string
  toolOperations?: MemoryMcpToolOperation[]
}): MemoryProvider {
  const { state, upstreamUrl } = input
  const providerId = input.providerId ?? 'fake-mem'
  return {
    descriptor: {
      id: providerId,
      pluginId: 'fake.memory',
      name: 'Fake Memory',
      version: '1.0.0',
      summary: 'Generic fake external memory provider for host tests',
      capabilities: {
        autoInject: true,
        autoRetain: true,
        sharedKnowledgeBase: true,
        autoProvisionBotKey: false,
        ...input.capabilities
      },
      adminConfigSchema: [{ key: 'endpoint', label: 'Endpoint', type: 'url', required: true }],
      botConfigSchema: [{ key: 'bank_id', label: 'Bank', type: 'string' }]
    },
    getStatus: async () => ({ ok: true, state: 'connected' }),
    describeScopes: async () => [],
    onSessionStart: async (ctx) => {
      state.starts.push({ botId: ctx.botId, sessionId: ctx.sessionId, role: ctx.sessionRole })
      state.ctxs.push({ stage: 'start', ctx })
    },
    onSessionEnd: async (ctx) => {
      state.ends.push({ botId: ctx.botId, sessionId: ctx.sessionId, role: ctx.sessionRole })
      state.ctxs.push({ stage: 'end', ctx })
    },
    beforeTurn: async (inputTurn) => {
      if (state.failBeforeTurn) {
        throw new Error('beforeTurn failed')
      }
      state.beforeTurn.push(inputTurn.ctx.botId)
      state.ctxs.push({ stage: 'beforeTurn', ctx: inputTurn.ctx })
      return {
        items: [
          {
            id: 'auto',
            content: `auto-inject:${inputTurn.ctx.botId}`,
            scope: 'bot-private'
          }
        ],
        formattedContext: `[auto] auto-inject:${inputTurn.ctx.botId}`
      }
    },
    afterTurn: async (inputTurn) => {
      if (state.failAfterTurn) {
        throw new Error('afterTurn failed')
      }
      state.afterTurn.push({
        botId: inputTurn.ctx.botId,
        turnId: inputTurn.turnId,
        messages: inputTurn.messages.length
      })
      state.ctxs.push({ stage: 'afterTurn', ctx: inputTurn.ctx })
    },
    getSessionMcpConfig: async (ctx, auth) => {
      state.ctxs.push({ stage: 'mcpConfig', ctx })
      const kbKey = ctx.projectKey ? `${ctx.botId}:${ctx.projectKey}` : ''
      const kbLinked = kbKey !== '' && state.kbLinks?.has(kbKey) === true
      return {
        transport: 'http',
        url: upstreamUrl,
        headers: {
          authorization: `Bearer ${auth?.botSecrets?.bot_key ?? ''}`,
          'x-fake-bank': kbLinked ? `kb-${ctx.botId}` : String(auth?.botConfig?.bank_id ?? ''),
          'x-fake-key': auth?.botSecrets?.bot_key ?? ''
        },
        ...(input.toolOperations ? { toolOperations: input.toolOperations } : {})
      }
    },
    sharedKnowledge: {
      ensureProjectKB: async (kbInput) => ({ ok: true, kbId: `kb-${kbInput.projectKey}` }),
      ingestProjectDocs: async () => ({ ingestedCount: 0, skippedCount: 0 }),
      linkBotToProjectKB: async (linkInput) => {
        state.kbLinks?.add(`${linkInput.botId}:${linkInput.projectKey}`)
        return { ok: true }
      },
      unlinkBotFromProjectKB: async (linkInput) => {
        state.kbLinks?.delete(`${linkInput.botId}:${linkInput.projectKey}`)
        return { ok: true }
      },
      listLinkedKBs: async (linkInput) => {
        if (!linkInput.projectKey || !linkInput.botId) {
          return []
        }
        if (state.kbLinks && !state.kbLinks.has(`${linkInput.botId}:${linkInput.projectKey}`)) {
          return []
        }
        return [
          {
            projectKey: linkInput.projectKey,
            kbId: `kb-${linkInput.projectKey}`,
            name: 'Fake project KB',
            linkedBotIds: [linkInput.botId]
          }
        ]
      }
    },
    recall: async () => {
      state.directRecall++
      return { items: [] }
    },
    write: async () => {
      state.directWrite++
      return { ok: true }
    },
    forget: async () => ({ ok: true })
  }
}
