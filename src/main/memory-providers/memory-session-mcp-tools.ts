import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { BotToolServer } from '../../shared/bot-tools'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { MemorySessionRole } from '../../shared/memory-providers/memory-provider-schemas'
import type { BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import type { ToolRelayKeep } from '../bots/tool-relay/bot-tool-relay-fronts'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import type { ScopeResolver } from './scope-resolver'

export const ORCA_MEMORY_MCP_TOKEN_ENV = 'ORCA_MEMORY_MCP_TOKEN'
const ENV_REFERENCING_AGENTS = new Set(['claude', 'pi'])

export async function resolveCoordinatorSessionMemoryTools(
  deps: {
    registry: MemoryProviderRegistry
    scopeResolver: ScopeResolver
    relay: Pick<BotToolRelay, 'grantMemoryScope'>
  },
  record: Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'location'> & {
    lineageRootId?: string
  },
  launchDirectory: string,
  baseTools: SessionMcpTools,
  options?: {
    keepFor?: ToolRelayKeep
    sessionRole?: MemorySessionRole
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
  const ext = resolved.bot.externalMemory
  if (!ext?.on || !ext.providerId) {
    return baseTools
  }
  const entry = await deps.registry.getActiveProvider(ext.providerId)
  if (!entry || !entry.provider.getSessionMcpConfig) {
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
    const grant = await deps.relay.grantMemoryScope({
      owner: resolved.bot.id,
      providerId: entry.provider.descriptor.id,
      scopeCtx: resolved.ctx,
      upstream,
      normalizeForAntigravity: record.provider === 'antigravity',
      ...(options?.keepFor ? { keepFor: options.keepFor } : {})
    })
    const usesEnvRef = ENV_REFERENCING_AGENTS.has(record.provider)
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
