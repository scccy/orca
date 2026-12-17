import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  installCodex,
  installDsh,
  statusCodex,
  statusDsh,
  uninstallCodex,
  uninstallDsh
} from './dsh-codex-adapters'
import {
  isRecord,
  mergeTaggedArrayEntry,
  readJsonObject,
  optionalObject,
  removeManagedHooks,
  writeJsonObject
} from './managed-blocks'
import {
  ORCA_MEMORY_BRIDGE_MARKER,
  type MemoryCliTarget,
  type TargetInstallResult,
  type TargetStatusResult,
  type TargetUninstallResult
} from './types'

export type TargetContext = {
  pendingWrites?: Map<string, string>
  homeDir: string
  dshHomeDir: string
  bridgeCommand: string
  deferInOrca: boolean
  deferOfficialDsh: boolean
}

type JsonHooksTargetSpec = {
  target: Exclude<MemoryCliTarget, 'dsh' | 'codex'>
  detectPaths: (ctx: TargetContext) => string[]
  hooksPath: (ctx: TargetContext) => string
  mcpPath: (ctx: TargetContext) => string
  style: 'nested' | 'flat'
  events: { name: string; hookEvent: 'session-start' | 'prompt' | 'stop'; timeout: number }[]
  extraVersion?: number
}

const JSON_HOOK_SPECS: Record<Exclude<MemoryCliTarget, 'dsh' | 'codex'>, JsonHooksTargetSpec> = {
  claude: {
    target: 'claude',
    detectPaths: (c) => [join(c.homeDir, '.claude')],
    hooksPath: (c) => join(c.homeDir, '.claude', 'settings.json'),
    mcpPath: (c) => join(c.homeDir, '.claude.json'),
    style: 'nested',
    events: [
      { name: 'SessionStart', hookEvent: 'session-start', timeout: 15 },
      { name: 'UserPromptSubmit', hookEvent: 'prompt', timeout: 15 },
      { name: 'Stop', hookEvent: 'stop', timeout: 30 }
    ]
  },
  agy: {
    target: 'agy',
    detectPaths: (c) => [
      join(c.homeDir, '.gemini', 'antigravity-cli'),
      join(c.homeDir, '.gemini', 'config')
    ],
    hooksPath: (c) => join(c.homeDir, '.gemini', 'config', 'hooks.json'),
    mcpPath: (c) => join(c.homeDir, '.gemini', 'config', 'mcp_config.json'),
    style: 'flat',
    events: [
      { name: 'PreInvocation', hookEvent: 'prompt', timeout: 15 },
      { name: 'Stop', hookEvent: 'stop', timeout: 30 }
    ]
  },
  cursor: {
    target: 'cursor',
    detectPaths: (c) => [join(c.homeDir, '.cursor')],
    hooksPath: (c) => join(c.homeDir, '.cursor', 'hooks.json'),
    mcpPath: (c) => join(c.homeDir, '.cursor', 'mcp.json'),
    style: 'flat',
    extraVersion: 1,
    events: [
      { name: 'sessionStart', hookEvent: 'session-start', timeout: 15 },
      { name: 'beforeSubmitPrompt', hookEvent: 'prompt', timeout: 15 },
      { name: 'stop', hookEvent: 'stop', timeout: 30 },
      { name: 'preCompact', hookEvent: 'session-start', timeout: 15 }
    ]
  }
}

function buildHookEntry(
  ctx: TargetContext,
  target: MemoryCliTarget,
  hookEvent: 'session-start' | 'prompt' | 'stop',
  timeout: number,
  style: 'nested' | 'flat'
): Record<string, unknown> {
  const command = `${ctx.bridgeCommand} memory bridge --target ${target} --hook ${hookEvent} --marker ${ORCA_MEMORY_BRIDGE_MARKER}`
  if (style === 'nested') {
    return { hooks: [{ type: 'command', command, timeout }] }
  }
  return { command, timeout }
}

function buildMcpEntry(ctx: TargetContext, target: MemoryCliTarget): Record<string, unknown> {
  return {
    command: ctx.bridgeCommand,
    args: ['memory', 'bridge-mcp', '--target', target, '--marker', ORCA_MEMORY_BRIDGE_MARKER],
    env: { ORCA_MEMORY_BRIDGE_TARGET: target }
  }
}

function isBridgeServer(server: unknown, target: MemoryCliTarget): boolean {
  return (
    isRecord(server) &&
    Array.isArray(server.args) &&
    server.args[0] === 'memory' &&
    server.args[1] === 'bridge-mcp' &&
    server.args[2] === '--target' &&
    server.args[3] === target &&
    server.args[4] === '--marker' &&
    server.args[5] === ORCA_MEMORY_BRIDGE_MARKER
  )
}

function installJsonTarget(spec: JsonHooksTargetSpec, ctx: TargetContext): TargetInstallResult {
  const hooksFile = spec.hooksPath(ctx)
  const mcpFile = spec.mcpPath(ctx)
  const hooksCfg = readJsonObject(hooksFile)
  if (spec.extraVersion !== undefined && hooksCfg.version === undefined) {
    hooksCfg.version = spec.extraVersion
  }
  if (spec.style === 'nested' || spec.target === 'cursor') {
    const hooksObj = optionalObject(hooksCfg.hooks, hooksFile)
    for (const ev of spec.events) {
      hooksObj[ev.name] = mergeTaggedArrayEntry(
        hooksObj[ev.name],
        ORCA_MEMORY_BRIDGE_MARKER,
        buildHookEntry(ctx, spec.target, ev.hookEvent, ev.timeout, spec.style)
      )
    }
    hooksCfg.hooks = hooksObj
  } else {
    for (const ev of spec.events) {
      hooksCfg[ev.name] = mergeTaggedArrayEntry(
        hooksCfg[ev.name],
        ORCA_MEMORY_BRIDGE_MARKER,
        buildHookEntry(ctx, spec.target, ev.hookEvent, ev.timeout, spec.style)
      )
    }
  }

  const mcpCfg = readJsonObject(mcpFile)
  const servers = optionalObject(mcpCfg.mcpServers, mcpFile)
  if (
    Object.hasOwn(servers, ORCA_MEMORY_BRIDGE_MARKER) &&
    !isBridgeServer(servers[ORCA_MEMORY_BRIDGE_MARKER], spec.target)
  ) {
    throw new Error(`Conflicting MCP server in ${mcpFile}; refusing to overwrite`)
  }
  servers[ORCA_MEMORY_BRIDGE_MARKER] = buildMcpEntry(ctx, spec.target)
  mcpCfg.mcpServers = servers
  const hooksChanged = writeJsonObject(hooksFile, hooksCfg, ctx.pendingWrites)
  const mcpChanged = writeJsonObject(mcpFile, mcpCfg, ctx.pendingWrites)

  return {
    target: spec.target,
    installed: true,
    changed: hooksChanged || mcpChanged,
    filesTouched: [hooksFile, mcpFile],
    conflicts: [],
    warnings: []
  }
}

function uninstallJsonTarget(spec: JsonHooksTargetSpec, ctx: TargetContext): TargetUninstallResult {
  const hooksFile = spec.hooksPath(ctx)
  const mcpFile = spec.mcpPath(ctx)
  let changed = false
  const touched: string[] = []

  const mcpCfg = readJsonObject(mcpFile)
  const servers = optionalObject(mcpCfg.mcpServers, mcpFile)
  const cfg = readJsonObject(hooksFile)
  const removed = removeManagedHooks(
    cfg,
    spec.style === 'nested' || spec.target === 'cursor',
    spec.events.map((ev) => ev.name),
    ORCA_MEMORY_BRIDGE_MARKER
  )
  if (removed && writeJsonObject(hooksFile, cfg, ctx.pendingWrites)) {
    changed = true
    touched.push(hooksFile)
  }
  if (isBridgeServer(servers[ORCA_MEMORY_BRIDGE_MARKER], spec.target)) {
    delete servers[ORCA_MEMORY_BRIDGE_MARKER]
    if (Object.keys(servers).length === 0) {
      delete mcpCfg.mcpServers
    }
    if (writeJsonObject(mcpFile, mcpCfg, ctx.pendingWrites)) {
      changed = true
      touched.push(mcpFile)
    }
  }

  return {
    target: spec.target,
    removed: true,
    changed,
    filesTouched: touched,
    restoredConflicts: 0
  }
}

function statusJsonTarget(spec: JsonHooksTargetSpec, ctx: TargetContext): TargetStatusResult {
  const hooksFile = spec.hooksPath(ctx)
  const mcpFile = spec.mcpPath(ctx)
  const detected = spec.detectPaths(ctx).some((p) => existsSync(p))
  const hooksText = existsSync(hooksFile) ? readFileSync(hooksFile, 'utf8') : ''
  const mcpText = existsSync(mcpFile) ? readFileSync(mcpFile, 'utf8') : ''
  const installed =
    hooksText.includes(ORCA_MEMORY_BRIDGE_MARKER) || mcpText.includes(ORCA_MEMORY_BRIDGE_MARKER)
  return {
    target: spec.target,
    detected,
    installed,
    configPaths: [hooksFile, mcpFile],
    conflicts: []
  }
}

export function installTarget(target: MemoryCliTarget, ctx: TargetContext): TargetInstallResult {
  if (target === 'dsh') {
    return installDsh(ctx)
  }
  if (target === 'codex') {
    return installCodex(ctx)
  }
  return installJsonTarget(JSON_HOOK_SPECS[target], ctx)
}

export function uninstallTarget(
  target: MemoryCliTarget,
  ctx: TargetContext
): TargetUninstallResult {
  if (target === 'dsh') {
    return uninstallDsh(ctx)
  }
  if (target === 'codex') {
    return uninstallCodex(ctx)
  }
  return uninstallJsonTarget(JSON_HOOK_SPECS[target], ctx)
}

export function statusTarget(target: MemoryCliTarget, ctx: TargetContext): TargetStatusResult {
  if (target === 'dsh') {
    return statusDsh(ctx)
  }
  if (target === 'codex') {
    return statusCodex(ctx)
  }
  return statusJsonTarget(JSON_HOOK_SPECS[target], ctx)
}
