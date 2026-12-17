type TerminalMemoryCloseHost = {
  memoryProviders?: {
    revokeWorkerTerminalMemoryChannelByHandle?: (terminalHandle: string, reason: string) => void
  }
}

function isTerminalMemoryCloseHost(value: object): value is TerminalMemoryCloseHost {
  return 'memoryProviders' in value
}

export function revokeClosedTerminalMemoryChannel(runtime: object, handle: string): void {
  if (!isTerminalMemoryCloseHost(runtime)) {
    return
  }
  runtime.memoryProviders?.revokeWorkerTerminalMemoryChannelByHandle?.(handle, 'terminal_closed')
}
