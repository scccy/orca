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
  type WorkerTerminalMemoryChannel,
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
  validateChannel: () => Promise<MemoryScopeContext | 'pending' | 'stale' | null>
  confirmChannel: (ctx: MemoryScopeContext) => 'ok' | 'pending' | 'stale' | null
  ttlMs: number
  onExpired: () => void
}

type ChannelEntry = {
  channelId: string
  bindingInstanceId: string
  dispatchId: string
  sessionId: string
  botId: string
  terminalHandle: string
  processIncarnation: string
}

type ChannelState =
  | { status: 'ok'; channel: WorkerTerminalMemoryChannel; binding: WorkerMemoryBinding }
  | { status: 'pending' | 'stale' | null }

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
  const readState = (entry: ChannelEntry): ChannelState => {
    const current = terminalChannel.registry.get(entry.channelId)
    if (!current?.active) {
      return { status: null }
    }
    if (current.expiresAt <= Date.now()) {
      return { status: revokeChannel('expired') }
    }
    if (!current.processIncarnation) {
      return { status: 'pending' }
    }
    if (
      current.terminalHandle !== entry.terminalHandle ||
      current.processIncarnation !== entry.processIncarnation
    ) {
      return { status: 'stale' }
    }
    const currentIncarnation =
      terminalChannel.getTerminalProcessIncarnation?.(current.terminalHandle) ?? null
    if (!currentIncarnation || currentIncarnation !== current.processIncarnation) {
      return { status: revokeChannel('terminal_process_changed') }
    }
    const binding = terminalChannel.getActiveBinding(current.terminalHandle)
    if (!binding) {
      return { status: 'pending' }
    }
    if (binding.botId !== current.botId) {
      return { status: revokeChannel('cross_bot_takeover') }
    }
    if (
      binding.instanceId !== entry.bindingInstanceId ||
      binding.dispatchId !== entry.dispatchId ||
      binding.sessionId !== entry.sessionId ||
      binding.botId !== entry.botId ||
      binding.terminalHandle !== entry.terminalHandle ||
      current.currentDispatchId !== entry.dispatchId ||
      current.currentSessionId !== entry.sessionId
    ) {
      return { status: 'stale' }
    }
    return { status: 'ok', channel: current, binding }
  }
  const contexts = new WeakMap<MemoryScopeContext, ChannelEntry>()
  const confirmChannel = (ctx: MemoryScopeContext): 'ok' | 'pending' | 'stale' | null => {
    const entry = contexts.get(ctx)
    return entry ? readState(entry).status : null
  }
  const validateChannel = async (): Promise<MemoryScopeContext | 'pending' | 'stale' | null> => {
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
    if (binding.terminalHandle !== current.terminalHandle) {
      return 'pending'
    }
    const entry: ChannelEntry = {
      channelId: current.id,
      bindingInstanceId: binding.instanceId,
      dispatchId: binding.dispatchId,
      sessionId: binding.sessionId,
      botId: binding.botId,
      terminalHandle: current.terminalHandle,
      processIncarnation: current.processIncarnation
    }
    const initial = readState(entry)
    if (initial.status !== 'ok') {
      return initial.status
    }
    const live = await deps.scopeResolver.resolve(
      {
        sessionId: initial.binding.sessionId,
        lineageRootId: initial.binding.sessionId,
        workspaceId: initial.binding.worktreeId ?? record.location.workspaceId,
        launchDirectory: initial.binding.launchDirectory ?? launchDirectory,
        sessionRole: 'worker-dispatch'
      },
      'runtime'
    )
    const afterScope = readState(entry)
    if (afterScope.status !== 'ok') {
      return afterScope.status
    }
    if (
      !live ||
      live.bot.id !== entry.botId ||
      live.bindingInstanceId !== entry.bindingInstanceId
    ) {
      return revokeChannel('scope_invalid')
    }
    if ((live.ctx.projectKey ?? null) !== afterScope.channel.projectKey) {
      return revokeChannel('project_changed')
    }
    const liveExt = live.bot.externalMemory
    if (!liveExt?.on || liveExt.providerId !== providerId) {
      return revokeChannel('provider_changed')
    }
    const liveEntry = await deps.registry.getActiveProvider(providerId)
    const afterProvider = readState(entry)
    if (afterProvider.status !== 'ok') {
      return afterProvider.status
    }
    if (!liveEntry || !liveEntry.provider.getSessionMcpConfig) {
      return revokeChannel('provider_unavailable')
    }
    const liveAuth = await deps.registry.resolveAuthFor(providerId, live.bot.id)
    const afterAuth = readState(entry)
    if (afterAuth.status !== 'ok') {
      return afterAuth.status
    }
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
    const afterConfig = readState(entry)
    if (afterConfig.status !== 'ok') {
      return afterConfig.status
    }
    if (!liveConfig || !sameMcpUpstreamConfig(liveConfig, upstream)) {
      return revokeChannel('provider_config_changed')
    }
    const effective: MemoryScopeContext = {
      ...live.ctx,
      sessionId: entry.sessionId,
      lineageRootId: entry.sessionId,
      sessionRole: 'worker-dispatch',
      permissions: intersectMemoryPermissions(live.ctx.permissions, afterConfig.channel.ceiling)
    }
    contexts.set(effective, entry)
    return effective
  }
  return { channelId: channel.id, validateChannel, confirmChannel, ttlMs, onExpired }
}
