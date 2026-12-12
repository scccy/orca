import { randomUUID } from 'node:crypto'
import { BotToolRelayScopeGuard } from './bot-key-relay.js'
import { HindsightHttpClient } from './hindsight-client.js'
import type {
  AfterTurnInput,
  AfterTurnResult,
  AutoInjectMode,
  BeforeTurnInput,
  BeforeTurnResult,
  HindsightAdminConfig,
  HindsightBotConfig,
  MemoryBrowseInput,
  MemoryBrowseResult,
  MemoryForgetInput,
  MemoryForgetResult,
  MemoryProvider,
  MemoryProviderCapabilities,
  MemoryProviderDiagnosis,
  MemoryProviderStatus,
  MemoryRecallInput,
  MemoryRecallResult,
  MemoryScopeContext,
  MemoryScopeDescriptor,
  MemoryWriteInput,
  MemoryWriteResult,
  ProvisionBotKeyResult
} from './memory-provider-spi.js'
import {
  browseBank,
  diagnoseProvider,
  forgetMemories,
  readProviderStatus
} from './provider-diagnostics.js'
import {
  LocalSessionStagingBuffer,
  buildHindsightScopes,
  buildScopeSourceContext,
  formatTurnMessages,
  parseCorrectionTopic,
  resolveScopeTags,
  slugifyTopic
} from './session-staging.js'
import {
  HindsightSharedKnowledge,
  botMemoryBankId,
  projectKnowledgeBankId
} from './shared-knowledge.js'
import { runBeforeTurnFallbackChain } from './turn-injection.js'

export const HINDSIGHT_CAPABILITIES: MemoryProviderCapabilities = {
  autoInject: true,
  autoRetain: true,
  sharedKnowledgeBase: true,
  autoProvisionBotKey: true,
  deepReflect: true,
  managedPages: true,
  nativeAclIsolation: false,
  degradedFallback: true
}

export type HindsightProviderOptions = {
  adminConfig: HindsightAdminConfig
  botConfig?: HindsightBotConfig
  relayGuard?: BotToolRelayScopeGuard
  fetchImpl?: typeof fetch
}

function parseTimeoutMs(raw: string | number | undefined, fallback = 5000): number {
  const value = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export class HindsightMemoryProvider implements MemoryProvider {
  readonly id = 'hindsight'
  readonly name = 'Hindsight'
  readonly capabilities = HINDSIGHT_CAPABILITIES
  readonly client: HindsightHttpClient
  readonly sharedKnowledge: HindsightSharedKnowledge
  readonly relayGuard: BotToolRelayScopeGuard

  private readonly defaultReflectTimeoutMs: number
  private readonly botConfig: HindsightBotConfig
  private readonly staging = new LocalSessionStagingBuffer()
  private degradedState: { degraded: boolean; reason?: string } = { degraded: false }

  constructor(options: HindsightProviderOptions) {
    this.defaultReflectTimeoutMs = parseTimeoutMs(options.adminConfig.reflectTimeoutMs, 5000)
    this.botConfig = options.botConfig ?? {}
    this.relayGuard = options.relayGuard ?? new BotToolRelayScopeGuard()
    const botKey = this.botConfig.botKey

    this.client = new HindsightHttpClient({
      endpoint: options.adminConfig.endpoint,
      token: options.adminConfig.adminToken,
      defaultTimeoutMs: this.defaultReflectTimeoutMs,
      fetchImpl: options.fetchImpl,
      beforeBankRequest: botKey
        ? (bankId, action) => {
            this.relayGuard.authorizeBankRequest(botKey, bankId, action)
          }
        : undefined
    })
    this.sharedKnowledge = new HindsightSharedKnowledge(this.client)
  }

  private assertScopeAccess(
    scope: MemoryScopeContext,
    bankId: string,
    action: 'read' | 'write'
  ): void {
    const token = scope.botKey ?? this.botConfig.botKey
    if (token) {
      this.relayGuard.authorizeBankRequest(token, bankId, action)
    }
  }

  describeScopes(ctx: MemoryScopeContext): MemoryScopeDescriptor[] {
    return buildHindsightScopes(ctx)
  }

  async beforeTurn(
    scope: MemoryScopeContext,
    input: BeforeTurnInput
  ): Promise<BeforeTurnResult | null> {
    const mode: AutoInjectMode = input.mode ?? this.botConfig.autoInjectMode ?? 'auto'
    const bankId = botMemoryBankId(scope.botId)
    if (mode !== 'off' && input.prompt.trim()) {
      this.assertScopeAccess(scope, bankId, 'read')
    }
    const outcome = await runBeforeTurnFallbackChain({
      client: this.client,
      bankId,
      tags: resolveScopeTags(scope),
      input,
      mode,
      defaultTimeoutMs: this.defaultReflectTimeoutMs
    })
    this.degradedState = outcome.degradedState
    return outcome.result
  }

  async afterTurn(scope: MemoryScopeContext, input: AfterTurnInput): Promise<AfterTurnResult> {
    const bankId = botMemoryBankId(scope.botId)
    this.assertScopeAccess(scope, bankId, 'write')
    const stagedCount = this.staging.append(scope, input.deltaMessages)
    const tags = resolveScopeTags(scope)
    const shouldFlush =
      input.flushBuffer === true || (input.flushBuffer !== false && input.outcome !== 'in_progress')

    if (!shouldFlush) {
      return { stagedCount, flushed: false, retained: false, tags }
    }

    const messages = this.staging.drain(scope)
    const content = formatTurnMessages(messages)
    if (!content) {
      return { stagedCount: 0, flushed: true, retained: false, tags }
    }

    const docId = `turn::${scope.sessionId ?? 'session'}::${Date.now()}`
    const operationId = randomUUID()
    await this.client.ensureMemoryBank(bankId, `Orca Bot ${scope.botId}`)
    const res = await this.client.retain(bankId, {
      async: true,
      operation_id: operationId,
      items: [
        {
          content,
          context: buildScopeSourceContext(scope),
          document_id: docId,
          tags,
          observation_scopes: 'per_tag',
          metadata: {
            source: 'orca',
            botId: scope.botId,
            outcome: input.outcome ?? 'completed',
            ...(scope.projectKey ? { projectKey: scope.projectKey } : {})
          }
        }
      ]
    })
    return {
      stagedCount: 0,
      flushed: true,
      retained: true,
      operationId: res.operation_id ?? operationId,
      documentId: docId,
      tags
    }
  }

  async recall(scope: MemoryScopeContext, input: MemoryRecallInput): Promise<MemoryRecallResult> {
    const bankId = botMemoryBankId(scope.botId)
    this.assertScopeAccess(scope, bankId, 'read')
    const tags = input.tags ?? resolveScopeTags(scope)
    const res = await this.client.recall(
      bankId,
      {
        query: input.query,
        max_tokens: input.maxTokens ?? 2048,
        tags,
        tags_match: 'any',
        ...(input.types ? { types: input.types } : {})
      },
      { timeoutMs: input.timeoutMs }
    )
    const items = (res.results ?? []).slice(0, input.limit ?? 20).map((item) => ({
      id: item.id,
      text: item.text,
      type: item.type,
      context: item.context,
      tags: item.tags,
      proofCount: item.proof_count,
      occurredAt: item.occurred_start
    }))
    return { bankId, items }
  }

  async write(scope: MemoryScopeContext, input: MemoryWriteInput): Promise<MemoryWriteResult> {
    const bankId = botMemoryBankId(scope.botId)
    this.assertScopeAccess(scope, bankId, 'write')
    await this.client.ensureMemoryBank(bankId, `Orca Bot ${scope.botId}`)

    const correctionTopic = parseCorrectionTopic(input.content, input.correctionTopic)
    const topicSlug = correctionTopic ? slugifyTopic(correctionTopic) : undefined
    const tags = resolveScopeTags(scope, [
      ...(input.tags ?? []),
      ...(topicSlug ? ['correction', `correction:${topicSlug}`] : [])
    ])
    const documentId =
      input.documentId ?? (topicSlug ? `correction::${topicSlug}` : `note::${randomUUID()}`)
    const operationId = randomUUID()

    const res = await this.client.retain(bankId, {
      async: input.async ?? false,
      operation_id: operationId,
      items: [
        {
          content: input.content,
          context: input.context ?? buildScopeSourceContext(scope),
          document_id: documentId,
          tags,
          observation_scopes: 'per_tag',
          ...(correctionTopic ? { update_mode: 'replace' as const } : {}),
          metadata: {
            source: 'orca',
            botId: scope.botId,
            ...(correctionTopic ? { correctionTopic, supersedes: topicSlug ?? '' } : {}),
            ...input.metadata
          }
        }
      ]
    })

    return {
      bankId,
      documentId,
      operationId: res.operation_id,
      correctionApplied: Boolean(correctionTopic),
      ...(correctionTopic ? { correctionTopic } : {}),
      tags
    }
  }

  async forget(scope: MemoryScopeContext, input: MemoryForgetInput): Promise<MemoryForgetResult> {
    this.assertScopeAccess(scope, botMemoryBankId(scope.botId), 'write')
    return forgetMemories(this.client, scope, input)
  }

  async browse(
    scope: MemoryScopeContext,
    input: MemoryBrowseInput = {}
  ): Promise<MemoryBrowseResult> {
    this.assertScopeAccess(scope, botMemoryBankId(scope.botId), 'read')
    return browseBank(this.client, scope, input)
  }

  async getStatus(scope: MemoryScopeContext): Promise<MemoryProviderStatus> {
    return readProviderStatus(this.client, scope, this.degradedState)
  }

  async diagnose(scope: MemoryScopeContext): Promise<MemoryProviderDiagnosis> {
    return diagnoseProvider(this.client, scope, this.degradedState)
  }

  async provisionBotKey(scope: MemoryScopeContext): Promise<ProvisionBotKeyResult> {
    const bankId = botMemoryBankId(scope.botId)
    let linkedKBIds: string[] = []
    try {
      linkedKBIds = await this.sharedKnowledge.listLinkedKBs({ botId: scope.botId })
    } catch {
      linkedKBIds = scope.projectKey ? [projectKnowledgeBankId(scope.projectKey)] : []
    }
    if (scope.projectKey) {
      const projKb = projectKnowledgeBankId(scope.projectKey)
      if (!linkedKBIds.includes(projKb)) {
        linkedKBIds = [...linkedKBIds, projKb]
      }
    }
    return this.relayGuard.provisionBotKey(scope.botId, bankId, linkedKBIds)
  }
}
