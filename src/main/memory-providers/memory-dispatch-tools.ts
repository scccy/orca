import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { BotToolServer } from '../../shared/bot-tools'
import type { MemoryScopeContext } from '../../shared/memory-providers/memory-provider-schemas'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { ToolRelayKeep } from '../bots/tool-relay/bot-tool-relay-fronts'
import { hasAnyMemoryPermission } from './memory-upstream-config-match'
import {
  sameDispatchUpstreamConfig,
  sanitizeMcpUpstreamConfig
} from './memory-dispatch-binding-sanitize'
import { sameScopeContext } from './memory-session-mcp-tools'
import type {
  DispatchAccessFailureReason,
  DispatchAccessResult,
  DispatchAccessTrust
} from './memory-dispatch-access'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import type { MemoryProviderRelay } from './worker-memory-host'

export type DispatchMemoryToolsResult =
  | {
      ok: true
      botId: string
      dispatchId: string
      runId: string
      worktreeId?: string
      ctx: MemoryScopeContext
      tools: SessionMcpTools
    }
  | { ok: false; reason: DispatchAccessFailureReason; message: string }

export type DispatchMemoryToolsHost = {
  resolveDispatchAccess(
    trust: DispatchAccessTrust,
    dispatchId: string
  ): Promise<DispatchAccessResult>
  registry: MemoryProviderRegistry
  relay: MemoryProviderRelay
}

export async function resolveDispatchMemoryToolsFor(
  host: DispatchMemoryToolsHost,
  input: {
    trust: DispatchAccessTrust
    dispatchId: string
    ttlMs?: number
    keepFor?: ToolRelayKeep
  }
): Promise<DispatchMemoryToolsResult> {
  const access = await host.resolveDispatchAccess(input.trust, input.dispatchId)
  if (!access.ok) {
    return access
  }
  const { bot, ctx, binding } = access
  if (!bot.externalMemory?.on) {
    return {
      ok: false,
      reason: 'provider_unavailable',
      message: 'The original Bot has no active memory provider.'
    }
  }
  const providerId = binding.providerId
  const botConfig = { ...bot.externalMemory.botConfig, ...binding.botConfig }
  const entry = await host.registry.getActiveProvider(providerId)
  if (!entry || !entry.provider.getSessionMcpConfig) {
    return {
      ok: false,
      reason: 'provider_unavailable',
      message: 'The original Bot memory provider is unavailable.'
    }
  }
  const auth = await host.registry.resolveAuthFor(providerId, bot.id)
  const upstream = await withTimeout(
    entry.provider.getSessionMcpConfig(ctx, { ...auth, botConfig }).catch(() => null),
    entry.recallTimeoutMs,
    null
  )
  if (!upstream || !sameDispatchUpstreamConfig(upstream, binding.upstream)) {
    return {
      ok: false,
      reason: 'provider_unavailable',
      message: 'The original Bot memory provider no longer matches the dispatch binding.'
    }
  }
  if (upstream.transport !== 'http' || !upstream.url) {
    return {
      ok: false,
      reason: 'tools_unavailable',
      message: 'The original Bot memory provider does not offer HTTP memory tools.'
    }
  }
  const upstreamShape = sanitizeMcpUpstreamConfig(upstream)
  const validate = async (): Promise<MemoryScopeContext | null> => {
    const live = await host.resolveDispatchAccess(input.trust, input.dispatchId)
    if (!live.ok || live.bot.id !== bot.id) {
      return null
    }
    const liveExt = live.bot.externalMemory
    if (!liveExt?.on || live.binding.providerId !== providerId) {
      return null
    }
    const liveEntry = await host.registry.getActiveProvider(providerId)
    if (!liveEntry || !liveEntry.provider.getSessionMcpConfig) {
      return null
    }
    const liveAuth = await host.registry.resolveAuthFor(providerId, live.bot.id)
    const liveConfig = await withTimeout(
      liveEntry.provider
        .getSessionMcpConfig(live.ctx, {
          ...liveAuth,
          botConfig
        })
        .catch(() => null),
      liveEntry.recallTimeoutMs,
      null
    )
    if (
      !liveConfig ||
      !sameDispatchUpstreamConfig(liveConfig, binding.upstream) ||
      !sameDispatchUpstreamConfig(liveConfig, upstreamShape)
    ) {
      return null
    }
    return hasAnyMemoryPermission(live.ctx.permissions) && sameScopeContext(live.ctx, ctx)
      ? live.ctx
      : null
  }
  const grant = await host.relay.grantMemoryScope({
    owner: bot.id,
    providerId,
    scopeCtx: ctx,
    upstream,
    normalizeForAntigravity: false,
    validate,
    recheck: validate,
    ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
    ...(input.keepFor ? { keepFor: input.keepFor } : {})
  })
  const server: BotToolServer = {
    name: upstream.name ?? `memory-${providerId}`,
    url: grant.mcpUrl,
    transport: 'http',
    headers: { authorization: `Bearer ${grant.token}` }
  }
  const tools = SessionMcpTools.none.withAppendedServer(server, {}, {}, grant.front ?? null)
  return {
    ok: true,
    botId: bot.id,
    dispatchId: access.dispatchId,
    runId: access.runId,
    ...(ctx.worktreeId ? { worktreeId: ctx.worktreeId } : {}),
    ctx,
    tools
  }
}
