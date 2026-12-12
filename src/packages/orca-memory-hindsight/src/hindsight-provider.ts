import { BotToolRelayScopeGuard } from './bot-key-relay.js'
import { HindsightHttpClient } from './hindsight-client.js'
import { HINDSIGHT_CAPABILITIES, HINDSIGHT_PROVIDER_DESCRIPTOR } from './hindsight-descriptor.js'
import type {
  HindsightAdminConfig,
  HindsightBotConfig,
  MemoryAfterTurnInput,
  MemoryBeforeTurnInput,
  MemoryBrowseInput,
  MemoryBrowseResult,
  MemoryForgetInput,
  MemoryForgetResult,
  MemoryProvider,
  MemoryProviderConfigRecord,
  MemoryProviderDescriptor,
  MemoryProviderProvisionBotKeyInput,
  MemoryProviderProvisionBotKeyResult,
  MemoryProviderResolvedAuth,
  MemoryProviderStatus,
  MemoryProviderStatusInput,
  MemoryRecallInput,
  MemoryRecallResult,
  MemoryScopeBinding,
  MemoryScopeContext,
  MemorySessionMcpConfig,
  MemoryWriteInput,
  MemoryWriteResult
} from './memory-provider-spi.js'
import { browseBank, forgetMemories, readProviderStatus } from './provider-diagnostics.js'
import {
  buildAfterTurnRetain,
  buildRecallResult,
  buildScopedClient,
  buildWriteRetain,
  parseTimeoutMs,
  resolveAuthBotKey,
  resolveEndpointAndToken,
  resolveInjectMode,
  unpackStatusInput,
  type ClientAuthInput
} from './provider-config-auth.js'
import {
  LocalSessionStagingBuffer,
  buildHindsightScopes,
  formatTurnMessages,
  resolveScopeTags
} from './session-staging.js'
import { HindsightSharedKnowledge, botMemoryBankId } from './shared-knowledge.js'
import { runBeforeTurnFallbackChain } from './turn-injection.js'

export { HINDSIGHT_CAPABILITIES, HINDSIGHT_PROVIDER_DESCRIPTOR }

export type HindsightProviderOptions = {
  adminConfig: HindsightAdminConfig
  botConfig?: HindsightBotConfig
  relayGuard?: BotToolRelayScopeGuard
  fetchImpl?: typeof fetch
}

export class HindsightMemoryProvider implements MemoryProvider {
  readonly descriptor: MemoryProviderDescriptor = HINDSIGHT_PROVIDER_DESCRIPTOR
  readonly client: HindsightHttpClient
  readonly sharedKnowledge: HindsightSharedKnowledge
  readonly relayGuard: BotToolRelayScopeGuard

  private readonly defaultAdminConfig: HindsightAdminConfig
  private readonly defaultReflectTimeoutMs: number
  private readonly botConfig: HindsightBotConfig
  private readonly fetchImpl?: typeof fetch
  private readonly staging = new LocalSessionStagingBuffer()
  private degradedState: { degraded: boolean; reason?: string } = { degraded: false }

  constructor(options: HindsightProviderOptions) {
    this.defaultAdminConfig = options.adminConfig
    this.defaultReflectTimeoutMs = parseTimeoutMs(options.adminConfig.reflectTimeoutMs, 5000)
    this.botConfig = options.botConfig ?? {}
    this.fetchImpl = options.fetchImpl
    this.relayGuard = options.relayGuard ?? new BotToolRelayScopeGuard()
    const botKey = this.botConfig.botKey

    this.client = new HindsightHttpClient({
      endpoint: options.adminConfig.endpoint,
      token: options.adminConfig.adminToken,
      defaultTimeoutMs: this.defaultReflectTimeoutMs,
      fetchImpl: options.fetchImpl,
      beforeBankRequest: botKey
        ? (bankId, action) => this.relayGuard.authorizeBankRequest(botKey, bankId, action)
        : undefined
    })

    this.sharedKnowledge = new HindsightSharedKnowledge(this.client, (auth) =>
      this.clientForAdminAuth(auth)
    )
  }

  private clientForAdminAuth(auth?: ClientAuthInput, botKey?: string): HindsightHttpClient {
    return buildScopedClient({
      defaults: this.defaultAdminConfig,
      defaultClient: this.client,
      defaultTimeoutMs: this.defaultReflectTimeoutMs,
      relayGuard: this.relayGuard,
      fetchImpl: this.fetchImpl,
      auth,
      botKey
    })
  }

  private clientForCall(auth?: MemoryProviderResolvedAuth, botKey?: string): HindsightHttpClient {
    return this.clientForAdminAuth(auth, botKey ?? resolveAuthBotKey(this.botConfig.botKey, auth))
  }

  private assertScopeAccess(
    bankId: string,
    action: 'read' | 'write',
    auth?: MemoryProviderResolvedAuth
  ): string | undefined {
    const token = resolveAuthBotKey(this.botConfig.botKey, auth)
    if (token) {
      this.relayGuard.authorizeBankRequest(token, bankId, action)
    }
    return token
  }

  describeScopes(ctx: MemoryScopeContext): Promise<MemoryScopeBinding[]> {
    return Promise.resolve(buildHindsightScopes(ctx))
  }

  async getStatus(
    ctxOrInput?: Partial<MemoryScopeContext> | MemoryProviderStatusInput
  ): Promise<MemoryProviderStatus> {
    const { ctx, auth } = unpackStatusInput(ctxOrInput)
    return readProviderStatus(this.clientForAdminAuth(auth), ctx, this.degradedState)
  }

  async beforeTurn(
    input: MemoryBeforeTurnInput & {
      auth?: MemoryProviderResolvedAuth
      timeoutMs?: number
    }
  ): Promise<MemoryRecallResult | null> {
    const mode = resolveInjectMode(
      input.mode,
      input.auth?.botConfig?.autoInjectMode,
      this.botConfig.autoInjectMode
    )
    const bankId = botMemoryBankId(input.ctx.botId)
    const botKey =
      mode !== 'off' && mode !== 'manual' && input.userText.trim()
        ? this.assertScopeAccess(bankId, 'read', input.auth)
        : resolveAuthBotKey(this.botConfig.botKey, input.auth)
    const timeoutMs =
      input.timeoutMs ??
      parseTimeoutMs(input.auth?.adminConfig?.reflectTimeoutMs, this.defaultReflectTimeoutMs)

    const outcome = await runBeforeTurnFallbackChain({
      client: this.clientForCall(input.auth, botKey),
      bankId,
      tags: resolveScopeTags(input.ctx),
      userText: input.userText,
      mode,
      timeoutMs,
      defaultTimeoutMs: timeoutMs
    })
    this.degradedState = outcome.degradedState
    if (!outcome.result) {
      return null
    }
    return {
      items: [
        {
          content: outcome.result.context,
          scope: bankId,
          metadata: {
            strategyUsed: outcome.result.strategyUsed,
            degraded: outcome.result.degraded,
            fallbackChain: outcome.result.fallbackChain,
            durationMs: outcome.result.durationMs,
            bankId
          }
        }
      ],
      formattedContext: outcome.result.context
    }
  }

  async afterTurn(
    input: MemoryAfterTurnInput & {
      auth?: MemoryProviderResolvedAuth
      flushBuffer?: boolean
    }
  ): Promise<void> {
    const bankId = botMemoryBankId(input.ctx.botId)
    const botKey = this.assertScopeAccess(bankId, 'write', input.auth)
    this.staging.append(input.ctx, input.messages)
    const shouldFlush =
      input.flushBuffer === true || (input.flushBuffer !== false && input.outcome !== 'in_progress')
    if (!shouldFlush) {
      return
    }
    const content = formatTurnMessages(this.staging.drain(input.ctx))
    if (!content) {
      return
    }
    const client = this.clientForCall(input.auth, botKey)
    await client.ensureMemoryBank(bankId, `Orca Bot ${input.ctx.botId}`)
    await client.retain(
      bankId,
      buildAfterTurnRetain(input, content, input.auth?.adminConfig?.extractionMode)
    )
  }

  async recall(
    input: MemoryRecallInput & {
      auth?: MemoryProviderResolvedAuth
      tags?: string[]
      types?: ('world' | 'experience' | 'observation')[]
      timeoutMs?: number
    }
  ): Promise<MemoryRecallResult> {
    const bankId = botMemoryBankId(input.ctx.botId)
    const botKey = this.assertScopeAccess(bankId, 'read', input.auth)
    const res = await this.clientForCall(input.auth, botKey).recall(
      bankId,
      {
        query: input.query,
        max_tokens: 2048,
        tags: input.tags ?? resolveScopeTags(input.ctx),
        tags_match: 'any',
        ...(input.types ? { types: input.types } : {})
      },
      { timeoutMs: input.timeoutMs }
    )
    return buildRecallResult(bankId, res.results ?? [], input.maxItems, input.maxChars)
  }

  async write(
    input: MemoryWriteInput & { auth?: MemoryProviderResolvedAuth }
  ): Promise<MemoryWriteResult> {
    const bankId = botMemoryBankId(input.ctx.botId)
    const botKey = this.assertScopeAccess(bankId, 'write', input.auth)
    const client = this.clientForCall(input.auth, botKey)
    await client.ensureMemoryBank(bankId, `Orca Bot ${input.ctx.botId}`)
    const { documentId, uri, payload } = buildWriteRetain(bankId, input)
    await client.retain(bankId, payload)
    return { ok: true, id: documentId, uri }
  }

  async forget(
    input: MemoryForgetInput & { auth?: MemoryProviderResolvedAuth }
  ): Promise<MemoryForgetResult> {
    const botKey = this.assertScopeAccess(botMemoryBankId(input.ctx.botId), 'write', input.auth)
    return forgetMemories(this.clientForCall(input.auth, botKey), input)
  }

  async browse(
    input: MemoryBrowseInput & { auth?: MemoryProviderResolvedAuth }
  ): Promise<MemoryBrowseResult> {
    const botKey = this.assertScopeAccess(botMemoryBankId(input.ctx.botId), 'read', input.auth)
    return browseBank(this.clientForCall(input.auth, botKey), input)
  }

  async provisionBotKey(
    input: MemoryProviderProvisionBotKeyInput
  ): Promise<MemoryProviderProvisionBotKeyResult> {
    const bankId = botMemoryBankId(input.botId)
    const client = this.clientForAdminAuth({
      adminConfig: input.adminConfig,
      adminSecrets: input.adminSecrets
    })
    if (client.endpoint) {
      await client
        .ensureMemoryBank(bankId, `Orca Bot ${input.botName || input.botId}`)
        .catch(() => undefined)
    }
    const linkedKBIds = await this.sharedKnowledge
      .listLinkedKBs({
        botId: input.botId,
        adminConfig: input.adminConfig,
        adminSecrets: input.adminSecrets
      })
      .then((kbs) => kbs.map((kb) => kb.kbId))
      .catch(() => [])
    const { token } = this.relayGuard.provisionBotKey(input.botId, bankId, linkedKBIds)
    const existingConfig: MemoryProviderConfigRecord = input.existingBotConfig ?? {}
    return {
      botSecrets: { botKey: token },
      botConfig: { ...existingConfig, memoryBankId: bankId }
    }
  }

  async getSessionMcpConfig(
    ctx: MemoryScopeContext,
    auth?: MemoryProviderResolvedAuth
  ): Promise<MemorySessionMcpConfig | null> {
    const { endpoint, adminToken } = resolveEndpointAndToken(
      this.defaultAdminConfig,
      this.defaultReflectTimeoutMs,
      auth
    )
    if (!endpoint) {
      return null
    }
    const botKey = resolveAuthBotKey(this.botConfig.botKey, auth)
    const headers: Record<string, string> = {}
    if (adminToken) {
      headers.authorization = `Bearer ${adminToken}`
    }
    if (botKey) {
      headers['x-orca-bot-key'] = botKey
    }
    return {
      name: 'memory-hindsight',
      transport: 'http',
      url: `${endpoint.replace(/\/+$/, '')}/mcp/${encodeURIComponent(botMemoryBankId(ctx.botId))}/`,
      ...(Object.keys(headers).length > 0 ? { headers } : {})
    }
  }
}
