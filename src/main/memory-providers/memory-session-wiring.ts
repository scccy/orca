import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { MemorySessionRole } from '../../shared/memory-providers/memory-provider-schemas'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { StructuredAgentSessionTurnContext } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { MemoryRuntimeCoordinator } from './memory-runtime-coordinator'

export function sessionMemoryRoleOf(
  lookAround: {
    botOfLook: (sessionId: string) => unknown
    botOfTidyUp: (sessionId: string) => unknown
  },
  sessionId: string
): MemorySessionRole | undefined {
  if (lookAround.botOfLook(sessionId) !== null) {
    return 'look-around'
  }
  if (lookAround.botOfTidyUp(sessionId) !== null) {
    return 'tidy-up'
  }
  return undefined
}

export async function mergeSessionMemoryTools(
  coordinator: MemoryRuntimeCoordinator | undefined,
  record: AgentSessionRecord,
  launchDirectory: string,
  baseTools: SessionMcpTools,
  options: {
    relays: boolean
    spawnToken?: string
    sessionRole?: MemorySessionRole
  }
): Promise<SessionMcpTools> {
  if (!coordinator) {
    return baseTools
  }
  return coordinator.resolveSessionMemoryTools(
    { ...record, lineageRootId: record.forkedFrom?.sessionId },
    launchDirectory,
    baseTools,
    {
      ...(options.relays && record.sessionId
        ? {
            keepFor: {
              chatKey: record.sessionId,
              cwd: launchDirectory,
              ...(options.spawnToken ? { spawnToken: options.spawnToken } : {})
            }
          }
        : {}),
      ...(options.sessionRole ? { sessionRole: options.sessionRole } : {})
    }
  )
}

export function buildMemoryCoordinatorWiringHooks(
  coordinator: MemoryRuntimeCoordinator | undefined,
  sessionRoleOf: (sessionId: string) => MemorySessionRole | undefined
): {
  externalMemoryRecall?: StructuredAgentSessionTurnContext['externalMemoryRecall']
  resolveSessionMemoryGuard?: (
    record: AgentSessionRecord,
    launchDirectory: string
  ) => ReturnType<MemoryRuntimeCoordinator['resolveDshMemoryGuard']>
} {
  if (!coordinator) {
    return {}
  }
  return {
    externalMemoryRecall: (sessionId, message) =>
      coordinator.beforeTurnRecall({
        sessionId,
        message,
        sessionRole: sessionRoleOf(sessionId)
      }),
    resolveSessionMemoryGuard: (record, launchDirectory) =>
      coordinator.resolveDshMemoryGuard(
        { ...record, lineageRootId: record.forkedFrom?.sessionId },
        launchDirectory,
        sessionRoleOf(record.sessionId)
      )
  }
}
