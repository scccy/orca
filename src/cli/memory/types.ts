export const MEMORY_CLI_TARGETS = ['dsh', 'claude', 'codex', 'agy', 'cursor'] as const

export type MemoryCliTarget = (typeof MEMORY_CLI_TARGETS)[number]

export const ORCA_MEMORY_BRIDGE_MARKER = 'orca-memory-bridge'

export type MemoryBridgeConfig = {
  version: 1
  provider: string
  endpoint: string
  sharedKnowledgePrefix: string
  deferInOrca: boolean
  deferOfficialDsh: boolean
  targets: MemoryCliTarget[]
  updatedAt: string
}

export type MemoryBridgeConflict = {
  target: MemoryCliTarget
  plugin: 'hindsight-official' | 'openviking'
  configPath: string
  detail: string
  deferred: boolean
}

export type TargetInstallResult = {
  target: MemoryCliTarget
  installed: boolean
  changed: boolean
  filesTouched: string[]
  conflicts: MemoryBridgeConflict[]
  warnings: string[]
}

export type TargetUninstallResult = {
  target: MemoryCliTarget
  removed: boolean
  changed: boolean
  filesTouched: string[]
  restoredConflicts: number
}

export type TargetStatusResult = {
  target: MemoryCliTarget
  detected: boolean
  installed: boolean
  configPaths: string[]
  conflicts: MemoryBridgeConflict[]
}

export type InstallMemoryBridgeOptions = {
  targets?: MemoryCliTarget[]
  deferInOrca?: boolean
  deferOfficialDsh?: boolean
  provider?: string
  endpoint?: string
  homeDir?: string
  dshHomeDir?: string
  bridgeCommand?: string
  env?: NodeJS.ProcessEnv
}

export type UninstallMemoryBridgeOptions = {
  targets?: MemoryCliTarget[]
  homeDir?: string
  dshHomeDir?: string
  env?: NodeJS.ProcessEnv
}

export type StatusMemoryBridgeOptions = {
  targets?: MemoryCliTarget[]
  homeDir?: string
  dshHomeDir?: string
  env?: NodeJS.ProcessEnv
}

export type BridgeHookEvent = 'session-start' | 'prompt' | 'stop'

export type BridgeHookInput = {
  event: BridgeHookEvent
  target: MemoryCliTarget
  cwd?: string
  prompt?: string
  messages?: { role: 'user' | 'assistant' | 'system'; content: string }[]
  sessionId?: string
  env?: NodeJS.ProcessEnv
  homeDir?: string
}

export type BridgeHookOutput = {
  deferred: boolean
  reason?: string
  projectKey?: string
  kbId?: string
  injectedContext?: string
  retained?: boolean
}
