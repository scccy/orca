import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  bridgeConfigPath,
  DEFAULT_BRIDGE_ENDPOINT,
  DEFAULT_BRIDGE_PROVIDER,
  readBridgeConfig,
  writeBridgeConfig
} from './bridge-runtime'
import {
  installTarget,
  statusTarget,
  uninstallTarget,
  type TargetContext
} from './cli-target-adapters'
import { writeConfigText } from './managed-blocks'
import {
  MEMORY_CLI_TARGETS,
  type InstallMemoryBridgeOptions,
  type MemoryBridgeConfig,
  type MemoryBridgeConflict,
  type MemoryCliTarget,
  type StatusMemoryBridgeOptions,
  type TargetInstallResult,
  type TargetStatusResult,
  type TargetUninstallResult,
  type UninstallMemoryBridgeOptions
} from './types'

export type InstallMemoryBridgeReport = {
  configPath: string
  config: MemoryBridgeConfig
  results: TargetInstallResult[]
  conflicts: MemoryBridgeConflict[]
}

export type UninstallMemoryBridgeReport = {
  results: TargetUninstallResult[]
}

export type StatusMemoryBridgeReport = {
  config: MemoryBridgeConfig | null
  targets: TargetStatusResult[]
  conflicts: MemoryBridgeConflict[]
}

function isMemoryCliTarget(value: string): value is MemoryCliTarget {
  return MEMORY_CLI_TARGETS.some((t) => t === value)
}

export function parseTargetsOption(raw?: string | MemoryCliTarget[]): MemoryCliTarget[] {
  if (!raw) {
    return [...MEMORY_CLI_TARGETS]
  }
  const list = Array.isArray(raw)
    ? raw
    : raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
  if (list.length === 0) {
    return [...MEMORY_CLI_TARGETS]
  }
  const invalid = list.filter((t) => !isMemoryCliTarget(t))
  if (invalid.length > 0) {
    throw new Error(
      `Unsupported CLI memory target(s): ${invalid.join(', ')}. Allowed: ${MEMORY_CLI_TARGETS.join(', ')}`
    )
  }
  const valid = list.filter(isMemoryCliTarget)
  return [...new Set(valid)]
}

function resolveTargetContext(opts: {
  homeDir?: string
  dshHomeDir?: string
  bridgeCommand?: string
  deferInOrca?: boolean
  deferOfficialDsh?: boolean
  env?: NodeJS.ProcessEnv
}): TargetContext {
  const env = opts.env ?? process.env
  const homeDir = opts.homeDir ?? homedir()
  const dshHomeDir = opts.dshHomeDir ?? env.DSH_HOME ?? join(homeDir, '.dsh')
  return {
    homeDir,
    dshHomeDir,
    bridgeCommand: opts.bridgeCommand ?? 'orca',
    deferInOrca: opts.deferInOrca ?? true,
    deferOfficialDsh: opts.deferOfficialDsh ?? false
  }
}

function planChanges(homeDir: string) {
  const existing = readBridgeConfig(homeDir)
  const path = bridgeConfigPath(homeDir)
  if (!existing && existsSync(path)) {
    throw new Error(`Invalid bridge config in ${path}; refusing to overwrite`)
  }
  const pendingWrites = new Map<string, string>()
  return {
    existing,
    pendingWrites,
    commit() {
      for (const [file, text] of pendingWrites) {
        writeConfigText(file, text)
      }
    }
  }
}

export function installMemoryBridge(
  options: InstallMemoryBridgeOptions = {}
): InstallMemoryBridgeReport {
  const targets = parseTargetsOption(options.targets)
  const ctx = resolveTargetContext(options)
  const { existing, pendingWrites, commit } = planChanges(ctx.homeDir)
  const config: MemoryBridgeConfig = {
    version: 1,
    provider: options.provider ?? existing?.provider ?? DEFAULT_BRIDGE_PROVIDER,
    endpoint: options.endpoint ?? existing?.endpoint ?? DEFAULT_BRIDGE_ENDPOINT,
    sharedKnowledgePrefix: existing?.sharedKnowledgePrefix ?? 'kb::proj::',
    deferInOrca: options.deferInOrca ?? existing?.deferInOrca ?? true,
    deferOfficialDsh: options.deferOfficialDsh ?? existing?.deferOfficialDsh ?? false,
    targets: [...new Set([...(existing?.targets ?? []), ...targets])],
    updatedAt: new Date().toISOString()
  }
  const results = targets.map((t) => installTarget(t, { ...ctx, pendingWrites }))
  commit()
  const configPath = writeBridgeConfig(config, ctx.homeDir)
  const conflicts = results.flatMap((r) => r.conflicts)
  return { configPath, config, results, conflicts }
}

export function uninstallMemoryBridge(
  options: UninstallMemoryBridgeOptions = {}
): UninstallMemoryBridgeReport {
  const targets = parseTargetsOption(options.targets)
  const ctx = resolveTargetContext(options)
  const { existing, pendingWrites, commit } = planChanges(ctx.homeDir)
  const results = targets.map((t) => uninstallTarget(t, { ...ctx, pendingWrites }))
  commit()
  if (existing && existing.targets.some((t) => targets.includes(t))) {
    const remaining = existing.targets.filter((t) => !targets.includes(t))
    writeBridgeConfig(
      { ...existing, targets: remaining, updatedAt: new Date().toISOString() },
      ctx.homeDir
    )
  }
  return { results }
}

export function getMemoryBridgeStatus(
  options: StatusMemoryBridgeOptions = {}
): StatusMemoryBridgeReport {
  const targets = parseTargetsOption(options.targets)
  const ctx = resolveTargetContext(options)
  const statuses = targets.map((t) => statusTarget(t, ctx))
  return {
    config: readBridgeConfig(ctx.homeDir),
    targets: statuses,
    conflicts: statuses.flatMap((s) => s.conflicts)
  }
}
