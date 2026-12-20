import type { BotToolServer } from '../../shared/bot-tools'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import {
  isRestrictedMemoryChat,
  providerSupportsSharedChannelIsolation
} from '../../shared/memory-providers/memory-chat-scope'
import type {
  MemoryScopeContext,
  MemorySessionRole
} from '../../shared/memory-providers/memory-provider-schemas'
import type { BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import type { ToolRelayKeep } from '../bots/tool-relay/bot-tool-relay-fronts'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import type { ScopeResolver } from './scope-resolver'
import { hasAnyMemoryPermission, sameMcpUpstreamConfig } from './memory-upstream-config-match'
import {
  openTerminalChannelGrant,
  type TerminalChannelOptions
} from './memory-session-terminal-channel'
import type { DispatchMemoryBindingRecord } from './memory-dispatch-bindings'

export const ORCA_MEMORY_MCP_TOKEN_ENV = 'ORCA_MEMORY_MCP_TOKEN'
const ENV_REFERENCING_AGENTS = new Set(['claude', 'pi'])

export function sameScopeContext(live: MemoryScopeContext, granted: MemoryScopeContext): boolean {
  return (
    live.botId === granted.botId &&
    live.sessionId === granted.sessionId &&
    live.lineageRootId === granted.lineageRootId &&
    live.sessionRole === granted.sessionRole &&
    live.projectKey === granted.projectKey &&
    live.repoRoot === granted.repoRoot &&
    live.worktreeId === granted.worktreeId &&
    live.runId === granted.runId &&
    live.dispatchId === granted.dispatchId &&
    live.caller?.kind === granted.caller?.kind &&
    live.caller?.id === granted.caller?.id &&
    live.chatVisibility === granted.chatVisibility &&
    live.isSharedChannel === granted.isSharedChannel &&
    live.externalWorkspaceId === granted.externalWorkspaceId &&
    live.externalChannelId === granted.externalChannelId &&
    live.requesterId === granted.requesterId &&
    live.isOwnerRequester === granted.isOwnerRequester &&
    live.permissions.botPrivate === granted.permissions.botPrivate &&
    live.permissions.botProject === granted.permissions.botProject &&
    live.permissions.projectShared === granted.permissions.projectShared &&
    live.permissions.sessionScratch === granted.permissions.sessionScratch
  )
}

export async function resolveCoordinatorSessionMemoryTools(
  deps: {
    registry: MemoryProviderRegistry
    scopeResolver: ScopeResolver
    relay: Pick<BotToolRelay, 'grantMemoryScope'> &
      Partial<Pick<BotToolRelay, 'revokeMemoryChannel'>>
    recordDispatchBinding?: (binding: DispatchMemoryBindingRecord) => void
  },
  record: {
    sessionId: string
    provider: string
    location: { workspaceId: string; [key: string]: unknown }
    lineageRootId?: string
  },
  launchDirectory: string,
  baseTools: SessionMcpTools,
  options?: {
    keepFor?: ToolRelayKeep
    sessionRole?: MemorySessionRole
    useEnvToken?: boolean
    bindingInstanceId?: string
    terminalChannel?: TerminalChannelOptions
  }
): Promise<SessionMcpTools> {
  const resolved = await deps.scopeResolver.resolve(
    {
      sessionId: record.sessionId,
      lineageRootId: record.lineageRootId,
      workspaceId: record.location.workspaceId,
      launchDirectory,
      sessionRole: options?.sessionRole
    },
    'runtime'
  )
  if (!resolved) {
    return baseTools
  }
  const bindingInstanceId = resolved.bindingInstanceId
  if (options?.bindingInstanceId !== undefined && options.bindingInstanceId !== bindingInstanceId) {
    return baseTools
  }
  if (!hasAnyMemoryPermission(resolved.ctx.permissions)) {
    return baseTools
  }
  const ext = resolved.bot.externalMemory
  if (!ext?.on || !ext.providerId) {
    return baseTools
  }
  const entry = await deps.registry.getActiveProvider(ext.providerId)
  if (!entry || !entry.provider.getSessionMcpConfig) {
    return baseTools
  }
  if (
    isRestrictedMemoryChat(resolved.ctx) &&
    !providerSupportsSharedChannelIsolation(entry.provider.descriptor.capabilities)
  ) {
    return baseTools
  }
  const auth = await deps.registry.resolveAuthFor(ext.providerId, resolved.bot.id)
  const upstream = await withTimeout(
    entry.provider
      .getSessionMcpConfig(resolved.ctx, { ...auth, botConfig: ext.botConfig ?? {} })
      .catch(() => null),
    entry.recallTimeoutMs,
    null
  )
  if (!upstream) {
    return baseTools
  }
  const serverName = upstream.name ?? `memory-${entry.provider.descriptor.id}`
  if (upstream.transport === 'http' && upstream.url) {
    const providerId = entry.provider.descriptor.id
    if (
      resolved.ctx.sessionRole === 'worker-dispatch' &&
      resolved.ctx.dispatchId &&
      resolved.ctx.runId &&
      resolved.ctx.projectKey
    ) {
      deps.recordDispatchBinding?.({
        dispatchId: resolved.ctx.dispatchId,
        runId: resolved.ctx.runId,
        botId: resolved.bot.id,
        ...(resolved.ctx.worktreeId ? { worktreeId: resolved.ctx.worktreeId } : {}),
        projectKey: resolved.ctx.projectKey,
        ...(resolved.ctx.projectName ? { projectName: resolved.ctx.projectName } : {}),
        ...(resolved.ctx.repoRoot ? { repoRoot: resolved.ctx.repoRoot } : {}),
        permissions: { ...resolved.ctx.permissions },
        providerId,
        botConfig: { ...ext.botConfig },
        upstream
      })
    }
    const lineageRootId = record.lineageRootId ?? resolved.ctx.lineageRootId
    const requestedSessionRole = options?.sessionRole ?? resolved.ctx.sessionRole
    const validateScope = async (): Promise<MemoryScopeContext | null> => {
      const live = await deps.scopeResolver.resolve(
        {
          sessionId: record.sessionId,
          lineageRootId,
          workspaceId: record.location.workspaceId,
          launchDirectory,
          sessionRole: requestedSessionRole
        },
        'runtime'
      )
      if (!live || live.bot.id !== resolved.bot.id) {
        return null
      }
      if (live.bindingInstanceId !== bindingInstanceId) {
        return null
      }
      const liveExt = live.bot.externalMemory
      if (!liveExt?.on || liveExt.providerId !== providerId) {
        return null
      }
      const liveEntry = await deps.registry.getActiveProvider(providerId)
      if (!liveEntry || !liveEntry.provider.getSessionMcpConfig) {
        return null
      }
      if (
        isRestrictedMemoryChat(live.ctx) &&
        !providerSupportsSharedChannelIsolation(liveEntry.provider.descriptor.capabilities)
      ) {
        return null
      }
      const liveAuth = await deps.registry.resolveAuthFor(providerId, live.bot.id)
      const liveConfig = await withTimeout(
        liveEntry.provider
          .getSessionMcpConfig(live.ctx, { ...liveAuth, botConfig: liveExt.botConfig ?? {} })
          .catch(() => null),
        liveEntry.recallTimeoutMs,
        null
      )
      if (!liveConfig || !sameMcpUpstreamConfig(liveConfig, upstream)) {
        return null
      }
      return hasAnyMemoryPermission(live.ctx.permissions) &&
        sameScopeContext(live.ctx, resolved.ctx)
        ? live.ctx
        : null
    }
    const terminalChannelGrant = options?.terminalChannel
      ? openTerminalChannelGrant({
          deps,
          terminalChannel: options.terminalChannel,
          resolved: { botId: resolved.bot.id, ctx: resolved.ctx },
          record,
          providerId,
          upstream,
          launchDirectory
        })
      : undefined
    const recheck = terminalChannelGrant
      ? async (): Promise<MemoryScopeContext | null> => {
          const checked = await terminalChannelGrant.validateChannel()
          return checked && typeof checked !== 'string' ? checked : null
        }
      : validateScope
    const grant = await deps.relay.grantMemoryScope({
      owner: resolved.bot.id,
      providerId,
      scopeCtx: resolved.ctx,
      upstream,
      normalizeForAntigravity: record.provider === 'antigravity',
      sharedChannelIsolation: providerSupportsSharedChannelIsolation(
        entry.provider.descriptor.capabilities
      ),
      validate: validateScope,
      recheck,
      ...terminalChannelGrant,
      ...(bindingInstanceId !== undefined ? { bindingInstanceId } : {}),
      ...(options?.keepFor ? { keepFor: options.keepFor } : {})
    })
    const usesEnvRef = options?.useEnvToken === true || ENV_REFERENCING_AGENTS.has(record.provider)
    const server: BotToolServer = {
      name: serverName,
      url: grant.mcpUrl,
      transport: 'http',
      headers: {
        authorization: usesEnvRef
          ? `Bearer \${${ORCA_MEMORY_MCP_TOKEN_ENV}}`
          : `Bearer ${grant.token}`
      }
    }
    return baseTools.withAppendedServer(
      server,
      usesEnvRef ? { [ORCA_MEMORY_MCP_TOKEN_ENV]: grant.token } : {},
      {},
      grant.front ?? null
    )
  }
  if (upstream.transport === 'stdio' && upstream.command) {
    if (
      resolved.ctx.sessionRole === 'worker-dispatch' ||
      options?.sessionRole === 'worker-dispatch'
    ) {
      return baseTools
    }
    const server: BotToolServer = {
      name: serverName,
      command: upstream.command,
      args: upstream.args ?? [],
      ...(upstream.env ? { env: upstream.env } : {})
    }
    return baseTools.withAppendedServer(server)
  }
  return baseTools
}
