import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type {
  MemoryScopeContext,
  MemorySessionMcpConfig
} from '../../shared/memory-providers/memory-provider-schemas'
import { DEFAULT_MEMORY_SCOPE_TTL_MS } from '../bots/tool-relay/bot-tool-relay-memory'
import { sameMcpUpstreamConfig } from './memory-upstream-config-match'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import type { ScopeResolver } from './scope-resolver'
import type { WorkerMemoryBinding } from './worker-memory-bindings'
import {
  intersectMemoryPermissions,
  type WorkerTerminalMemoryChannelRegistry
} from './worker-terminal-memory-channels'

export type TerminalChannelOptions = {
  terminalHandle: string
  dispatchId: string
  ttlMs?: number
  registry: WorkerTerminalMemoryChannelRegistry
  getTerminalProcessIncarnation?: (handle: string) => string | null
  getActiveBinding: (terminalHandle: string) => WorkerMemoryBinding | undefined
}

export type TerminalChannelGrant = {
  channelId: string
  validateChannel: () => Promise<MemoryScopeContext | 'pending' | null>
  ttlMs: number
  onExpired: () => void
}

export function openTerminalChannelGrant(input: {
  deps: {
    registry: MemoryProviderRegistry
    scopeResolver: ScopeResolver
    relay: { revokeMemoryChannel?: (channelId: string) => void }
  }
  terminalChannel: TerminalChannelOptions
  resolved: { botId: string; ctx: MemoryScopeContext }
  record: { sessionId: string; location: { workspaceId: string } }
  providerId: string
  upstream: MemorySessionMcpConfig
  launchDirectory: string
}): TerminalChannelGrant {
  const { deps, terminalChannel, resolved, record, providerId, upstream, launchDirectory } = input
  const previous = terminalChannel.registry.findActiveByTerminal(terminalChannel.terminalHandle)
  if (previous) {
    terminalChannel.registry.revoke(previous.id, 'terminal_replaced')
    deps.relay.revokeMemoryChannel?.(previous.id)
  }
  const ttlMs = terminalChannel.ttlMs ?? DEFAULT_MEMORY_SCOPE_TTL_MS
  const channel = terminalChannel.registry.create({
    terminalHandle: terminalChannel.terminalHandle,
    processIncarnation:
      terminalChannel.getTerminalProcessIncarnation?.(terminalChannel.terminalHandle) ?? null,
    botId: resolved.botId,
    providerId,
    upstream,
    ceiling: resolved.ctx.permissions,
    projectKey: resolved.ctx.projectKey ?? null,
    dispatchId: terminalChannel.dispatchId,
    sessionId: record.sessionId,
    ttlMs
  })
  const revokeChannel = (reason: string): null => {
    terminalChannel.registry.revoke(channel.id, reason)
    deps.relay.revokeMemoryChannel?.(channel.id)
    return null
  }
  const onExpired = (): void => {
    terminalChannel.registry.revoke(channel.id, 'expired')
  }
  const validateChannel = async (): Promise<MemoryScopeContext | 'pending' | null> => {
    const current = terminalChannel.registry.get(channel.id)
    if (!current?.active) {
      return null
    }
    if (current.expiresAt <= Date.now()) {
      return revokeChannel('expired')
    }
    if (!current.processIncarnation) {
      return 'pending'
    }
    const currentIncarnation =
      terminalChannel.getTerminalProcessIncarnation?.(current.terminalHandle) ?? null
    if (!currentIncarnation || currentIncarnation !== current.processIncarnation) {
      return revokeChannel('terminal_process_changed')
    }
    const binding = terminalChannel.getActiveBinding(current.terminalHandle)
    if (!binding) {
      return 'pending'
    }
    if (binding.botId !== current.botId) {
      return revokeChannel('cross_bot_takeover')
    }
    if (
      binding.dispatchId !== current.currentDispatchId ||
      binding.sessionId !== current.currentSessionId
    ) {
      terminalChannel.registry.recordContinuation(current.id, {
        dispatchId: binding.dispatchId,
        sessionId: binding.sessionId,
        botId: current.botId
      })
    }
    const live = await deps.scopeResolver.resolve(
      {
        sessionId: binding.sessionId,
        lineageRootId: binding.sessionId,
        workspaceId: binding.worktreeId ?? record.location.workspaceId,
        launchDirectory: binding.launchDirectory ?? launchDirectory,
        sessionRole: 'worker-dispatch'
      },
      'runtime'
    )
    if (!live || live.bot.id !== current.botId || live.bindingInstanceId !== binding.instanceId) {
      return revokeChannel('scope_invalid')
    }
    if ((live.ctx.projectKey ?? null) !== current.projectKey) {
      return revokeChannel('project_changed')
    }
    const liveExt = live.bot.externalMemory
    if (!liveExt?.on || liveExt.providerId !== providerId) {
      return revokeChannel('provider_changed')
    }
    const liveEntry = await deps.registry.getActiveProvider(providerId)
    if (!liveEntry || !liveEntry.provider.getSessionMcpConfig) {
      return revokeChannel('provider_unavailable')
    }
    const liveAuth = await deps.registry.resolveAuthFor(providerId, live.bot.id)
    const liveConfig = await withTimeout(
      liveEntry.provider
        .getSessionMcpConfig(live.ctx, {
          ...liveAuth,
          botConfig: liveExt.botConfig ?? {}
        })
        .catch(() => null),
      liveEntry.recallTimeoutMs,
      null
    )
    if (!liveConfig || !sameMcpUpstreamConfig(liveConfig, current.upstream)) {
      return revokeChannel('provider_config_changed')
    }
    return {
      ...live.ctx,
      sessionId: binding.sessionId,
      lineageRootId: binding.sessionId,
      sessionRole: 'worker-dispatch',
      permissions: intersectMemoryPermissions(live.ctx.permissions, current.ceiling)
    }
  }
  return { channelId: channel.id, validateChannel, ttlMs, onExpired }
}
