import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import type { MemoryRuntimeCoordinator } from './memory-runtime-coordinator'
import { resolveCoordinatorSessionMemoryTools } from './memory-session-mcp-tools'
import type { ScopeResolver } from './scope-resolver'
import type { WorkerMemoryBinding } from './worker-memory-bindings'
import type { MemoryProviderRelay } from './worker-memory-host'

export type ResolveWorkerMemoryToolsInput = {
  binding: Pick<
    WorkerMemoryBinding,
    'sessionId' | 'dispatchId' | 'worktreeId' | 'launchDirectory' | 'instanceId'
  >
  provider: string
  workspaceId: string
  launchDirectory: string
  ttlMs?: number
}

export type WorkerMemoryToolsHost = {
  relay: MemoryProviderRelay
  coordinator: MemoryRuntimeCoordinator
  registry: MemoryProviderRegistry
  scopeResolver: ScopeResolver
}

export function resolveWorkerMemoryTools(
  host: WorkerMemoryToolsHost,
  input: ResolveWorkerMemoryToolsInput
): Promise<SessionMcpTools> {
  return resolveCoordinatorSessionMemoryTools(
    { registry: host.registry, scopeResolver: host.scopeResolver, relay: host.relay },
    {
      sessionId: input.binding.sessionId,
      provider: input.provider,
      location: { workspaceId: input.workspaceId }
    },
    input.launchDirectory,
    SessionMcpTools.none,
    {
      useEnvToken: true,
      sessionRole: 'worker-dispatch',
      bindingInstanceId: input.binding.instanceId
    }
  )
}
