import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import type { MemoryRuntimeCoordinator } from './memory-runtime-coordinator'
import { resolveCoordinatorSessionMemoryTools } from './memory-session-mcp-tools'
import type { ScopeResolver } from './scope-resolver'
import type { WorkerMemoryBinding, WorkerMemoryBindingRegistry } from './worker-memory-bindings'
import type { WorkerTerminalMemoryChannelRegistry } from './worker-terminal-memory-channels'
import type { MemoryProviderRelay } from './worker-memory-host'
import type { DispatchMemoryBindingRecord } from './memory-dispatch-bindings'

export type ResolveWorkerMemoryToolsInput = {
  binding: Pick<
    WorkerMemoryBinding,
    'sessionId' | 'dispatchId' | 'worktreeId' | 'launchDirectory' | 'instanceId' | 'terminalHandle'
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
  bindings: WorkerMemoryBindingRegistry
  channels: WorkerTerminalMemoryChannelRegistry
  recordDispatchBinding?: (binding: DispatchMemoryBindingRecord) => void
  getTerminalProcessIncarnation?: (terminalHandle: string) => string | null
}

export function resolveWorkerTerminalMemoryTools(
  host: WorkerMemoryToolsHost,
  input: ResolveWorkerMemoryToolsInput
): Promise<SessionMcpTools> {
  const terminalChannel =
    input.binding.terminalHandle && input.binding.dispatchId
      ? {
          terminalHandle: input.binding.terminalHandle,
          dispatchId: input.binding.dispatchId,
          ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
          registry: host.channels,
          getTerminalProcessIncarnation: host.getTerminalProcessIncarnation,
          getActiveBinding: (terminalHandle: string) => {
            const matches = host.bindings
              .listActive()
              .filter((binding) => binding.terminalHandle === terminalHandle)
            return matches.length === 1 ? matches[0] : undefined
          }
        }
      : undefined
  return resolveCoordinatorSessionMemoryTools(
    {
      registry: host.registry,
      scopeResolver: host.scopeResolver,
      relay: host.relay,
      ...(host.recordDispatchBinding ? { recordDispatchBinding: host.recordDispatchBinding } : {})
    },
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
      bindingInstanceId: input.binding.instanceId,
      ...(terminalChannel ? { terminalChannel } : {})
    }
  )
}

export const resolveWorkerMemoryTools = resolveWorkerTerminalMemoryTools
