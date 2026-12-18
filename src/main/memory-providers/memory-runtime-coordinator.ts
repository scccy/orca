import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { isPromptCommand } from '../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type {
  MemorySessionRole,
  MemoryTurnMessage
} from '../../shared/memory-providers/memory-provider-schemas'
import type { BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import type { DshMemoryGuardInput } from '../dsh/dsh-memory-guard'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import { ORCA_MEMORY_MCP_TOKEN_ENV } from './memory-session-mcp-tools'
import {
  resolveRuntimeSessionMemoryTools,
  type RuntimeSessionMemoryToolsOptions,
  type RuntimeSessionMemoryToolsRecord
} from './memory-runtime-session-tools'
import {
  extractMemoryTurnMessagesFromItems,
  extractMessageText,
  formatRecallResult,
  resolveMemoryRecallTimeoutMs,
  scrubTurnMessagesWithSecrets
} from './memory-turn-payloads'
import type { ResolvedBotScope, ScopeResolver } from './scope-resolver'
import type { DispatchMemoryBindingRecord } from './memory-dispatch-bindings'
import {
  attachMemoryTurnCompletion,
  type MemoryTurnCompletionHost,
  type MemoryTurnCompletionOptions
} from './memory-turn-completion'

export {
  extractMemoryTurnMessagesFromItems,
  ORCA_MEMORY_MCP_TOKEN_ENV,
  scrubTurnMessagesWithSecrets
}

export class MemoryRuntimeCoordinator {
  private readonly lifecycleActive = new BoundedMap<string, boolean>({ maxEntries: 2_000 })
  private readonly retainedTurns = new BoundedMap<string, boolean>({ maxEntries: 4_000 })

  constructor(
    private readonly registry: MemoryProviderRegistry,
    private readonly scopeResolver: ScopeResolver,
    private readonly relay: Pick<BotToolRelay, 'grantMemoryScope'>,
    private readonly recordDispatchBinding?: (binding: DispatchMemoryBindingRecord) => void
  ) {}

  hasExternalMemory(): boolean {
    return this.scopeResolver.hasExternalMemory()
  }

  async resolveSessionScope(input: {
    sessionId: string
    lineageRootId?: string
    workspaceId?: string
    launchDirectory?: string
    sessionRole?: MemorySessionRole
  }): Promise<ResolvedBotScope | null> {
    return this.scopeResolver.resolve(input)
  }

  async beforeTurnRecall(input: {
    sessionId: string
    lineageRootId?: string
    workspaceId?: string
    launchDirectory?: string
    message: AgentJournalMessageItem
    sessionRole?: MemorySessionRole
  }): Promise<string | null> {
    if (
      input.message.role !== 'user' ||
      !Array.isArray(input.message.blocks) ||
      isPromptCommand(input.message)
    ) {
      return null
    }
    const userText = extractMessageText(input.message)
    if (!userText) {
      return null
    }
    const resolved = await this.scopeResolver.resolve(
      {
        sessionId: input.sessionId,
        lineageRootId: input.lineageRootId,
        workspaceId: input.workspaceId,
        launchDirectory: input.launchDirectory,
        sessionRole: input.sessionRole
      },
      'recall'
    )
    if (!resolved) {
      return null
    }
    const ext = resolved.bot.externalMemory
    if (!ext?.on || !ext.providerId || ext.autoInjectMode === 'manual') {
      return null
    }
    const entry = await this.registry.getActiveProvider(ext.providerId)
    if (
      !entry ||
      !entry.provider.descriptor.capabilities.autoInject ||
      !entry.provider.beforeTurn
    ) {
      return null
    }
    try {
      const auth = await this.registry.resolveAuthFor(ext.providerId, resolved.bot.id)
      const result = await withTimeout(
        entry.provider
          .beforeTurn({
            ctx: resolved.ctx,
            userText,
            mode: ext.autoInjectMode ?? 'auto',
            auth: { ...auth, botConfig: ext.botConfig ?? {} }
          })
          .catch(() => null),
        resolveMemoryRecallTimeoutMs(entry.recallTimeoutMs, auth),
        null
      )
      return formatRecallResult(entry.provider.descriptor.name, result)
    } catch {
      return null
    }
  }

  async afterTurnRetain(input: {
    sessionId: string
    lineageRootId?: string
    workspaceId: string
    launchDirectory?: string
    turnId: string
    messages: readonly MemoryTurnMessage[]
    outcome?: string
    sessionRole?: MemorySessionRole
  }): Promise<void> {
    if (input.messages.length === 0) {
      return
    }
    const resolved = await this.scopeResolver.resolve(
      {
        sessionId: input.sessionId,
        lineageRootId: input.lineageRootId,
        workspaceId: input.workspaceId,
        launchDirectory: input.launchDirectory,
        sessionRole: input.sessionRole
      },
      'runtime'
    )
    if (!resolved) {
      return
    }
    const ext = resolved.bot.externalMemory
    if (!ext?.on || !ext.providerId || ext.autoInjectMode === 'manual') {
      return
    }
    const entry = await this.registry.getActiveProvider(ext.providerId)
    if (!entry || !entry.provider.descriptor.capabilities.autoRetain || !entry.provider.afterTurn) {
      return
    }
    const retainKey = `${input.sessionId}\0${input.turnId}`
    if (this.retainedTurns.get(retainKey)) {
      return
    }
    this.retainedTurns.set(retainKey, true)
    try {
      const auth = await this.registry.resolveAuthFor(ext.providerId, resolved.bot.id)
      const secretValues = [
        ...Object.values(auth.adminSecrets),
        ...Object.values(auth.botSecrets)
      ].filter((value): value is string => typeof value === 'string')
      const messages = scrubTurnMessagesWithSecrets(input.messages, secretValues)
      await withTimeout(
        entry.provider.afterTurn({
          ctx: resolved.ctx,
          turnId: input.turnId,
          messages,
          ...(input.outcome ? { outcome: input.outcome } : {}),
          auth: { ...auth, botConfig: ext.botConfig ?? {} }
        }),
        entry.retainTimeoutMs,
        undefined
      )
    } catch (error) {
      console.warn('[memory-providers] afterTurn retain failed:', error)
    }
  }

  attachTurnCompletionHost(
    host: MemoryTurnCompletionHost,
    options?: MemoryTurnCompletionOptions
  ): () => void {
    return attachMemoryTurnCompletion(this, host, options)
  }

  async resolveSessionMemoryTools(
    record: RuntimeSessionMemoryToolsRecord,
    launchDirectory: string,
    baseTools: SessionMcpTools,
    options?: RuntimeSessionMemoryToolsOptions
  ): Promise<SessionMcpTools> {
    return resolveRuntimeSessionMemoryTools(
      {
        registry: this.registry,
        scopeResolver: this.scopeResolver,
        relay: this.relay,
        ...(this.recordDispatchBinding ? { recordDispatchBinding: this.recordDispatchBinding } : {})
      },
      record,
      launchDirectory,
      baseTools,
      options
    )
  }

  async resolveDshMemoryGuard(
    record: Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'location'> & {
      lineageRootId?: string
    },
    launchDirectory: string,
    sessionRole?: MemorySessionRole
  ): Promise<DshMemoryGuardInput | null> {
    if (record.provider !== 'dsh') {
      return null
    }
    const resolved = await this.scopeResolver.resolve(
      {
        sessionId: record.sessionId,
        lineageRootId: record.lineageRootId,
        workspaceId: record.location.workspaceId,
        launchDirectory,
        sessionRole
      },
      'runtime'
    )
    if (!resolved) {
      return null
    }
    const ext = resolved.bot.externalMemory
    if (!ext?.on || !ext.providerId) {
      return null
    }
    const entry = await this.registry.getActiveProvider(ext.providerId)
    if (!entry) {
      return null
    }
    const conflictHooks = entry.provider.descriptor.dshConflictHooks
    return {
      providerId: entry.provider.descriptor.id,
      ...(conflictHooks?.pluginIds ? { disablePluginIds: conflictHooks.pluginIds } : {}),
      ...(conflictHooks?.envFlags ? { envFlags: conflictHooks.envFlags } : {})
    }
  }

  async notifySessionLifecycle(
    kind: 'start' | 'end',
    input: {
      sessionId: string
      lineageRootId?: string
      workspaceId: string
      launchDirectory?: string
      sessionRole?: MemorySessionRole
    },
    preResolved?: ResolvedBotScope | null
  ): Promise<void> {
    if (kind === 'start') {
      if (this.lifecycleActive.get(input.sessionId)) {
        return
      }
      this.lifecycleActive.set(input.sessionId, true)
    } else {
      if (!this.lifecycleActive.get(input.sessionId)) {
        return
      }
      this.lifecycleActive.delete(input.sessionId)
    }
    try {
      const resolved =
        preResolved !== undefined ? preResolved : await this.scopeResolver.resolve(input, 'runtime')
      if (!resolved) {
        return
      }
      const ext = resolved.bot.externalMemory
      if (!ext?.on || !ext.providerId) {
        return
      }
      const entry = await this.registry.getActiveProvider(ext.providerId)
      if (!entry) {
        return
      }
      const fn = kind === 'start' ? entry.provider.onSessionStart : entry.provider.onSessionEnd
      if (!fn) {
        return
      }
      const auth = await this.registry.resolveAuthFor(ext.providerId, resolved.bot.id)
      await withTimeout(
        fn(resolved.ctx, { ...auth, botConfig: ext.botConfig ?? {} }).catch(() => undefined),
        entry.retainTimeoutMs,
        undefined
      )
    } catch {
      // Host lifecycle must never break worker start or release.
    }
  }
}
