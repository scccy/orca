import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { scaleRecord } from '../runtime/agent-session/records/agent-session-scale.test-fixture'
import type { RpcResponse } from '../runtime/rpc/core'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { MEMORY_PROVIDER_METHODS } from '../runtime/rpc/methods/memory-providers'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { S08Harness } from './worker-memory-s08-fixtures'
import { isRecord } from './worker-memory-test-support'

export function rpcResult<T>(response: RpcResponse): T {
  if (!('result' in response)) {
    throw new Error(`RPC failed: ${JSON.stringify(response.error)}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test helper returns the RPC response payload at the caller's declared type.
  return response.result as T
}

export function rpcResultOk(value: unknown): boolean | undefined {
  return isRecord(value) && typeof value.ok === 'boolean' ? value.ok : undefined
}

export type S08RpcDispatch = (
  params: Record<string, unknown>,
  caller: RpcCallerIdentity,
  options?: {
    pairedDeviceId?: string
    sessionId?: string
    callerScope?: RpcCallerScope
    clientKind?: 'runtime' | 'mobile'
  }
) => Promise<RpcResponse>

export function createT02RpcFixture(
  value: S08Harness,
  options?: { memoryProviders?: OrcaRuntimeService['memoryProviders'] }
): { dispatchTools: S08RpcDispatch } {
  const chatRecords = [
    scaleRecord('chat-bot-a', folderWorkspaceKey('ws-alpha')),
    scaleRecord('chat-bot-b', folderWorkspaceKey('ws-beta')),
    scaleRecord('t02-d1-worker', 'W1')
  ]
  const chatViews = chatRecords.map(agentSessionConversationView)
  const structuredStore = {
    getConversation: (sessionId: string) =>
      chatViews.find((record) => record.sessionId === sessionId) ?? null,
    listConversations: () => chatViews,
    getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] }),
    requireWritableRecord: (sessionId: string) => {
      const record = chatRecords.find((candidate) => candidate.sessionId === sessionId)
      if (!record) {
        throw new Error(`Agent session "${sessionId}" not found`)
      }
      return record
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host double implements only the structured store methods exercised by this test.
  setStructuredAgentSessionHost({
    deps: { store: structuredStore }
  } as unknown as StructuredAgentSessionHost)
  const orchestrationDb = {
    db: value.db,
    getWorkerTerminalResourceByProcessIncarnation: () => undefined,
    hasRecordedStructuredWorkerSession: () => false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime double implements only the RPC dependencies exercised by this test.
  const runtime = {
    getRuntimeId: () => 's08-t02-runtime',
    memoryProviders: options?.memoryProviders ?? value.service,
    getOrchestrationDb: () => orchestrationDb,
    ensureStructuredAgentSessionHost: async () => {},
    bots: { list: () => value.bots, update: async () => {} }
  } as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: MEMORY_PROVIDER_METHODS })
  let sequence = 0
  const dispatchTools = (
    params: Record<string, unknown>,
    caller: RpcCallerIdentity,
    options?: {
      pairedDeviceId?: string
      sessionId?: string
      callerScope?: RpcCallerScope
      clientKind?: 'runtime' | 'mobile'
    }
  ) =>
    dispatcher.dispatch(
      {
        id: `s08-t02-${++sequence}`,
        authToken: 'test',
        method: 'memoryProviders.dispatchTools',
        params,
        ...(options?.sessionId !== undefined
          ? { orchestrationCompatibilityEvidence: { agentSessionId: options.sessionId } }
          : {})
      },
      {
        caller,
        ...(options?.pairedDeviceId !== undefined
          ? { pairedDeviceId: options.pairedDeviceId }
          : {}),
        ...(options?.callerScope !== undefined ? { callerScope: options.callerScope } : {}),
        ...(options?.clientKind !== undefined ? { clientKind: options.clientKind } : {})
      }
    )
  return { dispatchTools }
}
