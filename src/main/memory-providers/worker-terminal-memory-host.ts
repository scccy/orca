import type {
  WorkerMemoryBindingRegistry,
  BindWorkerMemoryInput,
  WorkerMemoryBinding
} from './worker-memory-bindings'
import type { WorkerTerminalMemoryChannelRegistry } from './worker-terminal-memory-channels'

export type WorkerTerminalMemoryHostAccess = {
  bindings: WorkerMemoryBindingRegistry
  channels: WorkerTerminalMemoryChannelRegistry
  relay: { revokeMemoryChannel?: (channelId: string) => void }
  getTerminalProcessIncarnation?: (terminalHandle: string) => string | null
  resolveDispatchBotId: (dispatchId: string) => string | null
  bindWorkerMemory: (input: BindWorkerMemoryInput) => Promise<WorkerMemoryBinding>
  endWorkerBinding: (binding: WorkerMemoryBinding, reason: string) => Promise<void>
  workerMemoryExpected: (botId: string | null | undefined) => boolean
  markWorkerMemoryToolsUnavailable: (sessionId: string, reason: string) => unknown
}

export async function releaseWorkerMemoryTerminalForHost(
  access: WorkerTerminalMemoryHostAccess,
  terminalHandle: string,
  options?: { exceptDispatchId?: string; reason?: string }
): Promise<void> {
  for (const binding of access.bindings.listActive()) {
    if (
      binding.terminalHandle === terminalHandle &&
      (options?.exceptDispatchId === undefined || binding.dispatchId !== options.exceptDispatchId)
    ) {
      await access.endWorkerBinding(binding, options?.reason ?? 'terminal_released')
    }
  }
}

export async function adoptWorkerTerminalMemoryForHost(
  access: WorkerTerminalMemoryHostAccess,
  input: {
    dispatchId: string
    sessionId: string
    botId: string | null
    agent?: string
    worktreeId?: string
    terminalHandle: string
  }
): Promise<{ warning?: string; channelContinued: boolean; botId: string | null }> {
  const trustedBotId = access.resolveDispatchBotId(input.dispatchId)
  if (input.botId && input.botId !== trustedBotId) {
    throw new Error('Worker memory binding bot does not match trusted dispatch identity')
  }
  const botId = trustedBotId ?? input.botId
  const activeChannel = access.channels.findActiveByTerminal(input.terminalHandle)
  const hostIncarnation = access.getTerminalProcessIncarnation?.(input.terminalHandle) ?? null
  let channelContinued = false
  let gapKind: 'cross_bot' | 'invalid' | undefined
  if (activeChannel) {
    const sameBot = botId !== null && activeChannel.botId === botId
    const expired = activeChannel.expiresAt <= Date.now()
    const incarnationOk = Boolean(
      activeChannel.processIncarnation &&
      hostIncarnation &&
      activeChannel.processIncarnation === hostIncarnation
    )
    if (sameBot && !expired && incarnationOk) {
      channelContinued = true
    } else {
      const reason = !sameBot
        ? 'cross_bot_takeover'
        : expired
          ? 'expired'
          : 'terminal_process_changed'
      access.channels.revoke(activeChannel.id, reason)
      access.relay.revokeMemoryChannel?.(activeChannel.id)
      gapKind = !sameBot ? 'cross_bot' : 'invalid'
    }
  }
  for (const binding of access.bindings.listActive()) {
    if (binding.terminalHandle === input.terminalHandle) {
      await access.endWorkerBinding(binding, 'redispatched')
    }
  }
  const binding = await access.bindWorkerMemory({
    sessionId: input.sessionId,
    dispatchId: input.dispatchId,
    botId,
    kind: 'terminal',
    agent: input.agent,
    worktreeId: input.worktreeId,
    terminalHandle: input.terminalHandle
  })
  if (channelContinued && activeChannel) {
    access.channels.recordContinuation(activeChannel.id, {
      dispatchId: input.dispatchId,
      sessionId: binding.sessionId,
      botId: activeChannel.botId
    })
    return { channelContinued: true, botId }
  }
  if (!access.workerMemoryExpected(botId)) {
    return { channelContinued: false, botId }
  }
  const gapReason =
    gapKind === 'cross_bot'
      ? 'adopted_process_cross_bot_memory_revoked'
      : 'adopted_process_no_hot_inject'
  access.markWorkerMemoryToolsUnavailable(binding.sessionId, gapReason)
  return {
    warning: `Memory tools unavailable for this worker terminal: ${gapReason}`,
    channelContinued: false,
    botId
  }
}
