import { randomUUID } from 'node:crypto'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { hasAppEnvironment } from '../../../../../../../../shared/app-lifecycle/app-environment'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

/** Avoid allocating a profile-backed memory service in bare runtimes that never installed a profile. */
export function workerPlacementMemoryProviders(
  runtime: Pick<OrcaRuntimeService, 'memoryProviders'>
): OrcaRuntimeService['memoryProviders'] | null {
  if (hasAppEnvironment()) {
    return runtime.memoryProviders
  }
  const descriptor = Object.getOwnPropertyDescriptor(runtime, 'memoryProviders')
  return descriptor && 'value' in descriptor ? runtime.memoryProviders : null
}

export function workerMemoryBindingFor(
  runtime: Pick<OrcaRuntimeService, 'memoryProviders'>,
  dispatchId: string | undefined
) {
  const memoryProviders = dispatchId ? workerPlacementMemoryProviders(runtime) : null
  return dispatchId && memoryProviders
    ? {
        dispatchId,
        sessionId: `terminal-worker:${dispatchId}:${randomUUID()}`,
        botId: memoryProviders.resolveDispatchBotId(dispatchId)
      }
    : undefined
}

export function requireWorkerAuthority(runtime: OrcaRuntimeService, terminalHandle: string) {
  const authority = runtime.getOrchestrationDispatchAuthority(terminalHandle)
  const paneKey = authority?.paneKey ?? runtime.getTerminalPaneKey(terminalHandle)
  const processIncarnation =
    authority?.processIncarnation ?? runtime.getTerminalProcessIncarnation(terminalHandle)
  if (!paneKey || !processIncarnation) {
    throw new Error('stable_pane_required')
  }
  return {
    paneKey,
    processIncarnation,
    ...(authority?.launchTokenHash ? { launchTokenHash: authority.launchTokenHash } : {}),
    ...(authority?.hostScope ? { hostScope: JSON.stringify(authority.hostScope) } : {})
  }
}

/** Bind an Orca-dispatched terminal worker that adopted an already-running process; same-Bot continuations keep their channel. */
export async function adoptTerminalWorkerMemory(args: {
  runtime: Pick<OrcaRuntimeService, 'memoryProviders'>
  dispatchId: string
  worktreeId: string
  terminalHandle: string
  agent?: TuiAgent
}): Promise<string | undefined> {
  const { runtime } = args
  const memoryProviders = workerPlacementMemoryProviders(runtime)
  if (!memoryProviders) {
    return undefined
  }
  const botId = memoryProviders.resolveDispatchBotId(args.dispatchId)
  const sessionId = `terminal-worker:${args.dispatchId}:${randomUUID()}`
  const result = await memoryProviders.adoptWorkerTerminalMemory({
    dispatchId: args.dispatchId,
    sessionId,
    botId,
    agent: args.agent,
    worktreeId: args.worktreeId,
    terminalHandle: args.terminalHandle
  })
  return result.warning
}
