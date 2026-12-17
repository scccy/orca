import type { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'

export type WorkerTerminalMemoryLaunch = {
  sessionId: string
  agent: string | undefined
  configured: boolean
  refreshTools: () => Promise<SessionMcpTools | undefined>
  getTools: () => SessionMcpTools | undefined
}

export async function prepareWorkerTerminalMemoryLaunch(input: {
  memoryProviders: MemoryProviderService
  binding: { dispatchId: string; sessionId: string; botId: string | null }
  preAllocatedHandle: string
  agent: string | undefined
  workspaceId: string
  cwd: string
  launchCwd: string | undefined
}): Promise<WorkerTerminalMemoryLaunch> {
  const { memoryProviders, binding: memoryBinding, preAllocatedHandle, agent } = input
  const configured = memoryProviders.workerMemoryExpected(memoryBinding.botId)
  await memoryProviders.releaseWorkerMemoryTerminal(preAllocatedHandle, {
    exceptDispatchId: memoryBinding.dispatchId,
    reason: 'redispatched'
  })
  const binding = await memoryProviders.bindWorkerMemory({
    sessionId: memoryBinding.sessionId,
    dispatchId: memoryBinding.dispatchId,
    botId: memoryBinding.botId,
    kind: 'terminal',
    agent,
    worktreeId: input.workspaceId,
    terminalHandle: preAllocatedHandle,
    launchDirectory: input.launchCwd ?? input.cwd
  })
  let tools: SessionMcpTools | undefined
  const refreshTools = async (): Promise<SessionMcpTools | undefined> => {
    if (tools || (agent !== 'codex' && agent !== 'dsh')) {
      return tools
    }
    const active = memoryProviders.getWorkerMemoryBinding(binding.sessionId)
    if (!active?.botId) {
      return undefined
    }
    tools = await memoryProviders.resolveWorkerMemoryTools({
      binding: active,
      provider: agent,
      workspaceId: input.workspaceId,
      launchDirectory: active.launchDirectory ?? input.launchCwd ?? input.cwd
    })
    return tools
  }
  return { sessionId: binding.sessionId, agent, configured, refreshTools, getTools: () => tools }
}

export function resolveWorkerTerminalMemoryGap(input: {
  memoryProviders: MemoryProviderService
  sessionId: string | undefined
  configured: boolean
  agent: string | undefined
  tools: SessionMcpTools | undefined
  preAllocatedHandle: string
  adoptedStablePane: boolean
  existingChannel: { botId: string; expiresAt: number } | undefined
  boundBotId: string | undefined
}): string | undefined {
  const { memoryProviders, sessionId, configured, agent, tools, preAllocatedHandle } = input
  if (!sessionId || !configured) {
    return undefined
  }
  let gapReason: string | undefined
  if (input.adoptedStablePane) {
    const { existingChannel, boundBotId } = input
    const sameBotChannel =
      existingChannel &&
      boundBotId &&
      existingChannel.botId === boundBotId &&
      existingChannel.expiresAt > Date.now()
    if (!sameBotChannel) {
      gapReason =
        existingChannel && boundBotId && existingChannel.botId !== boundBotId
          ? 'adopted_process_cross_bot_memory_revoked'
          : 'adopted_process_no_hot_inject'
    }
  } else if (agent !== 'codex' && agent !== 'dsh' && agent !== undefined) {
    gapReason = 'terminal_mcp_adapter_unsupported'
  } else if (!tools || (tools.servers.length === 0 && Object.keys(tools.env).length === 0)) {
    gapReason = 'memory_tools_unresolved'
  }
  if (gapReason) {
    memoryProviders.markWorkerMemoryToolsUnavailable(sessionId, gapReason)
    memoryProviders.revokeWorkerTerminalMemoryChannelByHandle(preAllocatedHandle, gapReason)
  }
  return gapReason
}
