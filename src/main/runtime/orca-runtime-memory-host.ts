type TerminalIncarnationHost = {
  getTerminalProcessIncarnation?: (terminalHandle: string) => string | null
}

function isTerminalIncarnationHost(value: object): value is TerminalIncarnationHost {
  return 'getTerminalProcessIncarnation' in value
}

export function memoryProviderTerminalIncarnation(runtime: object, handle: string): string | null {
  if (!isTerminalIncarnationHost(runtime)) {
    return null
  }
  return runtime.getTerminalProcessIncarnation?.(handle) ?? null
}
