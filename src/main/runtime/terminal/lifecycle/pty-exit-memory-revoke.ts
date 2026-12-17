type TerminalMemoryRevokeHost = {
  memoryProviders?: {
    revokeWorkerTerminalMemoryChannelByHandle?: (terminalHandle: string, reason: string) => void
  }
}

function hasTerminalMemoryRevoke(value: object): value is TerminalMemoryRevokeHost {
  return 'memoryProviders' in value
}

export function revokeExitedTerminalMemoryChannels(
  runtime: object,
  surfaces: readonly { handle: string }[],
  options: { hostLost?: boolean; paneRespawning?: boolean }
): void {
  const reason = options.hostLost
    ? 'terminal_host_lost'
    : options.paneRespawning
      ? 'terminal_respawned'
      : 'terminal_exited'
  const memoryProviders = hasTerminalMemoryRevoke(runtime) ? runtime.memoryProviders : undefined
  for (const surface of surfaces) {
    memoryProviders?.revokeWorkerTerminalMemoryChannelByHandle?.(surface.handle, reason)
  }
}
