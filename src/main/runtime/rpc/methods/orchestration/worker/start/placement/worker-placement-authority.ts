import { randomUUID } from 'node:crypto'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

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
  agent: TuiAgent
}): Promise<string | undefined> {
  const { runtime } = args
  const botId = runtime.memoryProviders.resolveDispatchBotId(args.dispatchId)
  const sessionId = `terminal-worker:${args.dispatchId}:${randomUUID()}`
  const result = await runtime.memoryProviders.adoptWorkerTerminalMemory({
    dispatchId: args.dispatchId,
    sessionId,
    botId,
    agent: args.agent,
    worktreeId: args.worktreeId,
    terminalHandle: args.terminalHandle
  })
  return result.warning
}
