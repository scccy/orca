import { HindsightMemoryProvider } from './hindsight-provider.js'
import type {
  AfterTurnInput,
  AutoInjectMode,
  BeforeTurnInput,
  HindsightAdminConfig,
  HindsightBotConfig,
  MemoryBrowseInput,
  MemoryForgetInput,
  MemoryRecallInput,
  MemoryScopeContext,
  MemoryWriteInput,
  ProjectDescriptor,
  ProjectDocSource,
  TurnMessage
} from './memory-provider-spi.js'

export type WorkerHostBridge = {
  settings: {
    get(key: string): Promise<unknown>
  }
  secrets?: {
    get(key: string): Promise<string | undefined>
  }
  panels?: {
    handle(method: string, handler: (payload: unknown) => Promise<unknown>): void
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`Invalid ${label}: expected object`)
  }
  return value
}

function parseScopeContext(raw: unknown): MemoryScopeContext {
  const obj = requireRecord(raw, 'scope')
  if (typeof obj.botId !== 'string' || !obj.botId) {
    throw new Error('Invalid scope: missing botId')
  }
  return {
    botId: obj.botId,
    ...(typeof obj.projectKey === 'string' ? { projectKey: obj.projectKey } : {}),
    ...(typeof obj.sessionId === 'string' ? { sessionId: obj.sessionId } : {}),
    ...(typeof obj.botKey === 'string' ? { botKey: obj.botKey } : {})
  }
}

function parseScopedPayload(raw: unknown): {
  scope: MemoryScopeContext
  input: Record<string, unknown>
} {
  const obj = requireRecord(raw, 'payload')
  return {
    scope: parseScopeContext(obj.scope),
    input: isRecord(obj.input) ? obj.input : {}
  }
}

function parseStringArray(raw: unknown): string[] | undefined {
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : undefined
}

function parseAutoInjectMode(raw: unknown): AutoInjectMode | undefined {
  return raw === 'auto' || raw === 'pages' || raw === 'recall' || raw === 'off' ? raw : undefined
}

function parseBeforeTurnInput(input: Record<string, unknown>): BeforeTurnInput {
  return {
    prompt: typeof input.prompt === 'string' ? input.prompt : '',
    ...(typeof input.timeoutMs === 'number' ? { timeoutMs: input.timeoutMs } : {}),
    ...(parseAutoInjectMode(input.mode) ? { mode: parseAutoInjectMode(input.mode) } : {})
  }
}

function parseTurnMessages(raw: unknown): TurnMessage[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const out: TurnMessage[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.content !== 'string') {
      continue
    }
    const role =
      item.role === 'user' ||
      item.role === 'assistant' ||
      item.role === 'system' ||
      item.role === 'tool'
        ? item.role
        : 'user'
    out.push({
      role,
      content: item.content,
      ...(typeof item.timestamp === 'string' ? { timestamp: item.timestamp } : {})
    })
  }
  return out
}

function parseAfterTurnInput(input: Record<string, unknown>): AfterTurnInput {
  const outcome =
    input.outcome === 'completed' ||
    input.outcome === 'aborted' ||
    input.outcome === 'error' ||
    input.outcome === 'in_progress'
      ? input.outcome
      : undefined
  return {
    deltaMessages: parseTurnMessages(input.deltaMessages),
    ...(outcome ? { outcome } : {}),
    ...(typeof input.flushBuffer === 'boolean' ? { flushBuffer: input.flushBuffer } : {})
  }
}

function parseRecallInput(input: Record<string, unknown>): MemoryRecallInput {
  const tags = parseStringArray(input.tags)
  return {
    query: typeof input.query === 'string' ? input.query : '',
    ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
    ...(typeof input.maxTokens === 'number' ? { maxTokens: input.maxTokens } : {}),
    ...(tags ? { tags } : {}),
    ...(typeof input.timeoutMs === 'number' ? { timeoutMs: input.timeoutMs } : {})
  }
}

function parseWriteInput(input: Record<string, unknown>): MemoryWriteInput {
  const tags = parseStringArray(input.tags)
  return {
    content: typeof input.content === 'string' ? input.content : '',
    ...(typeof input.context === 'string' ? { context: input.context } : {}),
    ...(typeof input.documentId === 'string' ? { documentId: input.documentId } : {}),
    ...(tags ? { tags } : {}),
    ...(typeof input.correctionTopic === 'string'
      ? { correctionTopic: input.correctionTopic }
      : {}),
    ...(typeof input.async === 'boolean' ? { async: input.async } : {})
  }
}

function parseForgetInput(input: Record<string, unknown>): MemoryForgetInput {
  return {
    ...(typeof input.documentId === 'string' ? { documentId: input.documentId } : {}),
    ...(typeof input.query === 'string' ? { query: input.query } : {}),
    ...(typeof input.clearAll === 'boolean' ? { clearAll: input.clearAll } : {}),
    ...(typeof input.limit === 'number' ? { limit: input.limit } : {})
  }
}

function parseBrowseInput(input: Record<string, unknown>): MemoryBrowseInput {
  const kind =
    input.kind === 'all' || input.kind === 'pages' || input.kind === 'documents'
      ? input.kind
      : undefined
  return {
    ...(kind ? { kind } : {}),
    ...(typeof input.query === 'string' ? { query: input.query } : {}),
    ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
    ...(typeof input.offset === 'number' ? { offset: input.offset } : {})
  }
}

async function loadAdminConfig(orca: WorkerHostBridge): Promise<HindsightAdminConfig> {
  const endpoint = String((await orca.settings.get('endpoint')) ?? 'http://127.0.0.1:8888')
  const adminToken = (await orca.secrets?.get('adminToken')) ?? undefined
  const reflectTimeoutMs = String((await orca.settings.get('reflectTimeoutMs')) ?? '5000')
  const modeRaw = String((await orca.settings.get('extractionMode')) ?? 'concise')
  const extractionMode =
    modeRaw === 'verbose' || modeRaw === 'verbatim' || modeRaw === 'chunks' ? modeRaw : 'concise'
  return { endpoint, adminToken, reflectTimeoutMs, extractionMode }
}

async function loadBotConfig(orca: WorkerHostBridge): Promise<HindsightBotConfig> {
  const botKey = (await orca.secrets?.get('botKey')) ?? undefined
  const modeRaw = String((await orca.settings.get('autoInjectMode')) ?? 'auto')
  const autoInjectMode =
    modeRaw === 'pages' || modeRaw === 'recall' || modeRaw === 'off' ? modeRaw : 'auto'
  return { botKey, autoInjectMode }
}

export async function createProviderFromHost(
  orca: WorkerHostBridge
): Promise<HindsightMemoryProvider> {
  const [adminConfig, botConfig] = await Promise.all([loadAdminConfig(orca), loadBotConfig(orca)])
  return new HindsightMemoryProvider({ adminConfig, botConfig })
}

export default async function activate(orca: WorkerHostBridge): Promise<HindsightMemoryProvider> {
  const provider = await createProviderFromHost(orca)

  orca.panels?.handle('memory.describeScopes', async (raw) =>
    provider.describeScopes(parseScopeContext(raw))
  )
  orca.panels?.handle('memory.beforeTurn', async (raw) => {
    const { scope, input } = parseScopedPayload(raw)
    return provider.beforeTurn(scope, parseBeforeTurnInput(input))
  })
  orca.panels?.handle('memory.afterTurn', async (raw) => {
    const { scope, input } = parseScopedPayload(raw)
    return provider.afterTurn(scope, parseAfterTurnInput(input))
  })
  orca.panels?.handle('memory.status', async (raw) => provider.getStatus(parseScopeContext(raw)))
  orca.panels?.handle('memory.diagnose', async (raw) => provider.diagnose(parseScopeContext(raw)))
  orca.panels?.handle('memory.recall', async (raw) => {
    const { scope, input } = parseScopedPayload(raw)
    return provider.recall(scope, parseRecallInput(input))
  })
  orca.panels?.handle('memory.write', async (raw) => {
    const { scope, input } = parseScopedPayload(raw)
    return provider.write(scope, parseWriteInput(input))
  })
  orca.panels?.handle('memory.forget', async (raw) => {
    const { scope, input } = parseScopedPayload(raw)
    return provider.forget(scope, parseForgetInput(input))
  })
  orca.panels?.handle('memory.browse', async (raw) => {
    const { scope, input } = parseScopedPayload(raw)
    return provider.browse(scope, parseBrowseInput(input))
  })
  orca.panels?.handle('memory.provisionBotKey', async (raw) =>
    provider.provisionBotKey(parseScopeContext(raw))
  )
  orca.panels?.handle('memory.kb.ensure', async (raw) => {
    const obj = requireRecord(raw, 'project')
    const project: ProjectDescriptor = {
      projectKey: typeof obj.projectKey === 'string' ? obj.projectKey : '',
      ...(typeof obj.name === 'string' ? { name: obj.name } : {})
    }
    return provider.sharedKnowledge.ensureProjectKB(project)
  })
  orca.panels?.handle('memory.kb.ingest', async (raw) => {
    const obj = requireRecord(raw, 'ingest')
    const kbId = typeof obj.kbId === 'string' ? obj.kbId : ''
    const rawSources = Array.isArray(obj.sources) ? obj.sources : []
    const sources: ProjectDocSource[] = rawSources.filter(isRecord).map((s) => ({
      documentId: typeof s.documentId === 'string' ? s.documentId : '',
      content: typeof s.content === 'string' ? s.content : '',
      ...(typeof s.filename === 'string' ? { filename: s.filename } : {}),
      ...(parseStringArray(s.tags) ? { tags: parseStringArray(s.tags) } : {}),
      ...(typeof s.strategy === 'string' ? { strategy: s.strategy } : {})
    }))
    return provider.sharedKnowledge.ingestProjectDocs(kbId, sources)
  })
  orca.panels?.handle('memory.kb.link', async (raw) => {
    const obj = requireRecord(raw, 'link')
    return provider.sharedKnowledge.linkBotToProjectKB(
      { botId: typeof obj.botId === 'string' ? obj.botId : '' },
      typeof obj.kbId === 'string' ? obj.kbId : '',
      'ro'
    )
  })

  return provider
}
