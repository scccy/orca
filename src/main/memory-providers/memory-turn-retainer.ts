import { BoundedMap } from '../../shared/collections/bounded-map'
import { withTimeout, withTimeoutResult } from '../../shared/concurrency/promise-timeout-fallback'
import {
  isRestrictedMemoryChat,
  providerSupportsSharedChannelIsolation
} from '../../shared/memory-providers/memory-chat-scope'
import type {
  MemorySessionRole,
  MemoryTurnMessage
} from '../../shared/memory-providers/memory-provider-schemas'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import { scrubTurnMessagesWithSecrets } from './memory-turn-payloads'
import { hasAnyMemoryPermission } from './memory-upstream-config-match'
import type { ScopeResolver } from './scope-resolver'

export type MemoryTurnRetainInput = {
  sessionId: string
  lineageRootId?: string
  workspaceId: string
  launchDirectory?: string
  turnId: string
  messages: readonly MemoryTurnMessage[]
  outcome?: string
  sessionRole?: MemorySessionRole
}

export class MemoryTurnRetainer {
  private readonly retainedTurns = new BoundedMap<string, boolean>({ maxEntries: 4_000 })
  private readonly pendingRetains = new Map<string, Set<Promise<void>>>()
  private readonly turnsInFlight = new Set<string>()

  constructor(
    private readonly registry: MemoryProviderRegistry,
    private readonly scopeResolver: ScopeResolver
  ) {}

  retain(input: MemoryTurnRetainInput): Promise<void> {
    return this.trackPendingRetain(input.sessionId, () => this.performRetain(input))
  }

  trackPendingRetain<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    const promise = Promise.resolve().then(run)
    const tracked = promise.then(
      () => undefined,
      () => undefined
    )
    let pending = this.pendingRetains.get(sessionId)
    if (!pending) {
      pending = new Set()
      this.pendingRetains.set(sessionId, pending)
    }
    pending.add(tracked)
    void tracked.then(() => {
      pending.delete(tracked)
      if (pending.size === 0) {
        this.pendingRetains.delete(sessionId)
      }
    })
    return promise
  }

  async waitForPendingRetains(sessionId: string, timeoutMs = 5_000): Promise<void> {
    const pending = this.pendingRetains.get(sessionId)
    if (!pending || pending.size === 0) {
      return
    }
    await withTimeout(
      Promise.all(pending).then(() => undefined),
      timeoutMs,
      undefined
    )
  }

  private async performRetain(input: MemoryTurnRetainInput): Promise<void> {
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
      'runtime',
      { allowSettledBinding: true }
    )
    if (!resolved) {
      return
    }
    if (!hasAnyMemoryPermission(resolved.ctx.permissions)) {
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
    if (
      isRestrictedMemoryChat(resolved.ctx) &&
      !providerSupportsSharedChannelIsolation(entry.provider.descriptor.capabilities)
    ) {
      return
    }
    const retainKey = `${input.sessionId}\0${input.turnId}`
    if (this.retainedTurns.get(retainKey) || this.turnsInFlight.has(retainKey)) {
      return
    }
    this.turnsInFlight.add(retainKey)
    try {
      const auth = await this.registry.resolveAuthFor(ext.providerId, resolved.bot.id)
      const secretValues = [
        ...Object.values(auth.adminSecrets),
        ...Object.values(auth.botSecrets)
      ].filter((value): value is string => typeof value === 'string')
      const messages = scrubTurnMessagesWithSecrets(input.messages, secretValues)
      const result = await withTimeoutResult(
        entry.provider
          .afterTurn({
            ctx: resolved.ctx,
            turnId: input.turnId,
            messages,
            ...(input.outcome ? { outcome: input.outcome } : {}),
            auth: { ...auth, botConfig: ext.botConfig ?? {} }
          })
          .catch((error: unknown) => {
            console.warn('[memory-providers] afterTurn retain failed:', error)
            throw error
          }),
        entry.retainTimeoutMs
      )
      if (result.ok) {
        this.retainedTurns.set(retainKey, true)
      } else {
        console.warn('[memory-providers] afterTurn retain failed or timed out:', input.turnId)
      }
    } catch (error) {
      console.warn('[memory-providers] afterTurn retain failed:', error)
    } finally {
      this.turnsInFlight.delete(retainKey)
    }
  }
}
