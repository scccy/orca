import type { MemorySessionRole } from '../../shared/memory-providers/memory-provider-schemas'
import type { BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import type { ToolRelayKeep } from '../bots/tool-relay/bot-tool-relay-fronts'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { DispatchMemoryBindingRecord } from './memory-dispatch-bindings'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import { resolveCoordinatorSessionMemoryTools } from './memory-session-mcp-tools'
import type { ScopeResolver } from './scope-resolver'

export type RuntimeSessionMemoryToolsRecord = {
  sessionId: string
  provider: string
  location: { workspaceId: string; [key: string]: unknown }
  lineageRootId?: string
}

export type RuntimeSessionMemoryToolsOptions = {
  keepFor?: ToolRelayKeep
  sessionRole?: MemorySessionRole
  useEnvToken?: boolean
  bindingInstanceId?: string
}

export type RuntimeSessionMemoryToolsHost = {
  registry: MemoryProviderRegistry
  scopeResolver: ScopeResolver
  relay: Pick<BotToolRelay, 'grantMemoryScope'>
  recordDispatchBinding?: (binding: DispatchMemoryBindingRecord) => void
}

export function resolveRuntimeSessionMemoryTools(
  host: RuntimeSessionMemoryToolsHost,
  record: RuntimeSessionMemoryToolsRecord,
  launchDirectory: string,
  baseTools: SessionMcpTools,
  options?: RuntimeSessionMemoryToolsOptions
): Promise<SessionMcpTools> {
  return resolveCoordinatorSessionMemoryTools(
    {
      registry: host.registry,
      scopeResolver: host.scopeResolver,
      relay: host.relay,
      ...(host.recordDispatchBinding ? { recordDispatchBinding: host.recordDispatchBinding } : {})
    },
    record,
    launchDirectory,
    baseTools,
    options
  )
}
