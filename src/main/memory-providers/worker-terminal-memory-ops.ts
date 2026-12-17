import type { MemoryProviderRelay } from './worker-memory-host'
import type { WorkerMemoryBindingRegistry } from './worker-memory-bindings'
import type {
  WorkerTerminalMemoryChannel,
  WorkerTerminalMemoryChannelRegistry
} from './worker-terminal-memory-channels'

export type TerminalChannelOpsHost = {
  bindings: WorkerMemoryBindingRegistry
  channels: WorkerTerminalMemoryChannelRegistry
  relay: MemoryProviderRelay
  getTerminalProcessIncarnation?: (terminalHandle: string) => string | null
}

export function getActiveTerminalChannel(
  host: TerminalChannelOpsHost,
  terminalHandle: string
): WorkerTerminalMemoryChannel | undefined {
  return host.channels.findActiveByTerminal(terminalHandle)
}

export function activateTerminalChannel(
  host: TerminalChannelOpsHost,
  terminalHandle: string,
  processHandle = terminalHandle
): void {
  const channel = host.channels.findActiveByTerminal(terminalHandle)
  if (!channel) {
    return
  }
  const incarnation = host.getTerminalProcessIncarnation?.(processHandle) ?? null
  if (!incarnation) {
    return
  }
  const activated = host.channels.activate(channel.id, incarnation, processHandle)
  if (activated && processHandle !== terminalHandle) {
    for (const binding of host.bindings.listActive()) {
      if (binding.terminalHandle === terminalHandle) {
        binding.terminalHandle = processHandle
      }
    }
  }
}

export function revokeTerminalChannelByHandle(
  host: TerminalChannelOpsHost,
  terminalHandle: string,
  reason = 'terminal_closed'
): void {
  for (const channel of host.channels.revokeTerminal(terminalHandle, reason)) {
    host.relay.revokeMemoryChannel?.(channel.id)
  }
}

export function revokeTerminalChannelBySession(
  host: TerminalChannelOpsHost,
  sessionId: string,
  reason: string
): void {
  for (const channel of host.channels.revokeSession(sessionId, reason)) {
    host.relay.revokeMemoryChannel?.(channel.id)
  }
}
