export type MemoryProviderCapabilities = {
  autoInject: boolean
  autoRetain: boolean
  sharedKnowledgeBase: boolean
  autoProvisionBotKey: boolean
  deepReflect: boolean
  managedPages: boolean
  nativeAclIsolation: boolean
  degradedFallback: boolean
}

export type MemoryScopePermission = 'rw' | 'ro' | 'local'

export type MemoryScopeLayer = 'L1+L2' | 'L3' | 'L4'

export type MemoryScopeDescriptor = {
  id: string
  layer: MemoryScopeLayer
  label: string
  target: string
  bankId?: string
  kbId?: string
  permission: MemoryScopePermission
  tags?: string[]
  observationScopes?: 'per_tag' | 'combined' | 'shared'
  linkedToBankId?: string
  active: boolean
  description: string
}

export type MemoryScopeContext = {
  botId: string
  projectKey?: string
  sessionId?: string
  botKey?: string
}

export type AutoInjectMode = 'auto' | 'pages' | 'recall' | 'off'

export type ExtractionMode = 'concise' | 'verbose' | 'verbatim' | 'chunks'

export type HindsightAdminConfig = {
  endpoint: string
  adminToken?: string
  reflectTimeoutMs?: string | number
  extractionMode?: ExtractionMode
}

export type HindsightBotConfig = {
  botKey?: string
  autoInjectMode?: AutoInjectMode
}

export type BeforeTurnInput = {
  prompt: string
  timeoutMs?: number
  mode?: AutoInjectMode
}

export type BeforeTurnStrategy = 'reflect' | 'pages' | 'recall'

export type BeforeTurnResult = {
  context: string
  strategyUsed: BeforeTurnStrategy
  degraded: boolean
  fallbackChain: BeforeTurnStrategy[]
  durationMs: number
}

export type TurnMessage = {
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
  timestamp?: string
}

export type AfterTurnInput = {
  deltaMessages: TurnMessage[]
  outcome?: 'completed' | 'aborted' | 'error' | 'in_progress'
  flushBuffer?: boolean
}

export type AfterTurnResult = {
  stagedCount: number
  flushed: boolean
  retained: boolean
  operationId?: string
  documentId?: string
  tags: string[]
}

export type MemoryRecallInput = {
  query: string
  limit?: number
  maxTokens?: number
  tags?: string[]
  types?: ('world' | 'experience' | 'observation')[]
  timeoutMs?: number
}

export type MemoryRecallItem = {
  id: string
  text: string
  type?: string
  context?: string
  tags?: string[]
  proofCount?: number
  occurredAt?: string
}

export type MemoryRecallResult = {
  items: MemoryRecallItem[]
  bankId: string
}

export type MemoryWriteInput = {
  content: string
  context?: string
  documentId?: string
  tags?: string[]
  metadata?: Record<string, string>
  correctionTopic?: string
  async?: boolean
}

export type MemoryWriteResult = {
  bankId: string
  documentId: string
  operationId?: string
  correctionApplied: boolean
  correctionTopic?: string
  tags: string[]
}

export type MemoryForgetInput = {
  documentId?: string
  query?: string
  clearAll?: boolean
  limit?: number
}

export type MemoryForgetResult = {
  bankId: string
  deletedDocumentIds: string[]
  clearedAll: boolean
}

export type MemoryBrowseInput = {
  kind?: 'all' | 'pages' | 'documents'
  query?: string
  limit?: number
  offset?: number
}

export type MemoryPageSummary = {
  id: string
  name: string
  description?: string
  folder?: string
  tags?: string[]
  isStale?: boolean
}

export type MemoryDocumentSummary = {
  id: string
  tags?: string[]
  textLength?: number
  memoryUnitCount?: number
  updatedAt?: string
}

export type MemoryBrowseResult = {
  bankId: string
  pages: MemoryPageSummary[]
  documents: MemoryDocumentSummary[]
  pagesSupported: boolean
}

export type MemoryProviderStatus = {
  providerId: 'hindsight'
  reachable: boolean
  degraded: boolean
  degradedReason?: string
  latencyMs: number
  apiVersion?: string
  bankId: string
  bankExists: boolean
  linkedKBIds: string[]
  features: {
    knowledgeBanks: boolean
    bankConfigApi: boolean
    pages: boolean
    observations: boolean
  }
}

export type MemoryProviderDiagnosis = MemoryProviderStatus & {
  checks: {
    name: string
    ok: boolean
    detail: string
  }[]
}

export type BotKeyClaims = {
  version: 1
  botId: string
  memoryBankId: string
  linkedKBIds: string[]
  permissions: Record<string, 'rw' | 'ro'>
  issuedAt: string
}

export type ProvisionBotKeyResult = {
  token: string
  claims: BotKeyClaims
}

export type ProjectDescriptor = {
  projectKey: string
  name?: string
}

export type ProjectDocSource = {
  documentId: string
  filename?: string
  content: string
  tags?: string[]
  strategy?: string
}

export type IngestProjectDocsResult = {
  kbId: string
  ingestedDocumentIds: string[]
  skippedUnchangedDocumentIds: string[]
  operationIds: string[]
}

export type BotReference = {
  botId: string
}

export type SharedKnowledgeApi = {
  ensureProjectKB(project: ProjectDescriptor): Promise<{ kbId: string; created: boolean }>
  ingestProjectDocs(kbId: string, sources: ProjectDocSource[]): Promise<IngestProjectDocsResult>
  linkBotToProjectKB(
    botRef: BotReference,
    kbId: string,
    permission: 'ro'
  ): Promise<{ bankId: string; linkedKBIds: string[] }>
  unlinkBotFromProjectKB(
    botRef: BotReference,
    kbId: string
  ): Promise<{ bankId: string; linkedKBIds: string[] }>
  listLinkedKBs(botRef: BotReference): Promise<string[]>
}

export type MemoryProvider = {
  readonly id: string
  readonly name: string
  readonly capabilities: MemoryProviderCapabilities
  readonly sharedKnowledge: SharedKnowledgeApi
  describeScopes(ctx: MemoryScopeContext): MemoryScopeDescriptor[]
  beforeTurn(scope: MemoryScopeContext, input: BeforeTurnInput): Promise<BeforeTurnResult | null>
  afterTurn(scope: MemoryScopeContext, input: AfterTurnInput): Promise<AfterTurnResult>
  getStatus(scope: MemoryScopeContext): Promise<MemoryProviderStatus>
  diagnose(scope: MemoryScopeContext): Promise<MemoryProviderDiagnosis>
  recall(scope: MemoryScopeContext, input: MemoryRecallInput): Promise<MemoryRecallResult>
  write(scope: MemoryScopeContext, input: MemoryWriteInput): Promise<MemoryWriteResult>
  forget(scope: MemoryScopeContext, input: MemoryForgetInput): Promise<MemoryForgetResult>
  browse(scope: MemoryScopeContext, input?: MemoryBrowseInput): Promise<MemoryBrowseResult>
  provisionBotKey(scope: MemoryScopeContext): Promise<ProvisionBotKeyResult>
}
