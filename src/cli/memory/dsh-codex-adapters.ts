import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  MANAGED_START,
  isRecord,
  mergeTaggedArrayEntry,
  readJsonObject,
  stripManagedBlock,
  stripTaggedArrayEntry,
  unwrapDeferredBlocks,
  upsertManagedBlock,
  wrapLinesAsDeferred,
  writeJsonObject
} from './managed-blocks'
import {
  ORCA_MEMORY_BRIDGE_MARKER,
  type MemoryBridgeConflict,
  type TargetInstallResult,
  type TargetStatusResult,
  type TargetUninstallResult
} from './types'
import type { TargetContext } from './cli-target-adapters'

export function detectDshConflicts(text: string, configPath: string): MemoryBridgeConflict[] {
  const active = stripManagedBlock(text).replace(
    /# ORCA_MEMORY_DEFERRED_START[\s\S]*?# ORCA_MEMORY_DEFERRED_END/g,
    ''
  )
  const conflicts: MemoryBridgeConflict[] = []
  if (/HINDSIGHT_CODING_AGENTS_DSH_START|hindsight-coding-agents|id:\s*hindsight\b/i.test(active)) {
    conflicts.push({
      target: 'dsh',
      plugin: 'hindsight-official',
      configPath,
      detail:
        'Detected official @vectorize-io/hindsight-coding-agents plugin in dsh cordis.patch.yml',
      deferred: false
    })
  }
  if (/openviking/i.test(active)) {
    conflicts.push({
      target: 'dsh',
      plugin: 'openviking',
      configPath,
      detail: 'Detected OpenViking memory plugin in dsh cordis.patch.yml',
      deferred: false
    })
  }
  return conflicts
}

function deferLineMatches(
  text: string,
  pattern: RegExp,
  plugin: 'hindsight-official' | 'openviking',
  deferredPlugins: Set<'hindsight-official' | 'openviking'>
): string {
  const out: string[] = []
  for (const line of text.split('\n')) {
    if (pattern.test(line) && !line.trimStart().startsWith('#')) {
      deferredPlugins.add(plugin)
      out.push(wrapLinesAsDeferred(line))
    } else {
      out.push(line)
    }
  }
  return out.join('\n')
}

function deferDshConflictBlocks(text: string): {
  text: string
  deferredPlugins: Set<'hindsight-official' | 'openviking'>
} {
  const deferredPlugins = new Set<'hindsight-official' | 'openviking'>()
  const hindsightBlockRe =
    /# HINDSIGHT_CODING_AGENTS_DSH_START[\s\S]*?# HINDSIGHT_CODING_AGENTS_DSH_END/g
  let next = text.replace(hindsightBlockRe, (match) => {
    deferredPlugins.add('hindsight-official')
    return wrapLinesAsDeferred(match)
  })

  if (
    !deferredPlugins.has('hindsight-official') &&
    /id:\s*hindsight\b|hindsight-coding-agents/i.test(next)
  ) {
    next = deferLineMatches(next, /hindsight/i, 'hindsight-official', deferredPlugins)
  }
  if (/openviking/i.test(next)) {
    next = deferLineMatches(next, /openviking/i, 'openviking', deferredPlugins)
  }
  return { text: next, deferredPlugins }
}

export function installDsh(ctx: TargetContext): TargetInstallResult {
  const path = join(ctx.dshHomeDir, 'cordis.patch.yml')
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const rawContent = existing.trim() === '[]' ? '' : existing
  let working = stripManagedBlock(rawContent)
  const conflicts = detectDshConflicts(working, path)
  const warnings: string[] = []

  if (conflicts.length > 0 && ctx.deferOfficialDsh) {
    const deferred = deferDshConflictBlocks(working)
    working = deferred.text
    for (const conflict of conflicts) {
      conflict.deferred = deferred.deferredPlugins.has(conflict.plugin)
    }
  } else if (conflicts.length > 0) {
    warnings.push(
      `dsh: conflicting memory plugin(s) found (${conflicts.map((c) => c.plugin).join(', ')}); pass --defer-official-dsh to defer them safely`
    )
  }

  const block = [
    '- insert:',
    `    - id: ${ORCA_MEMORY_BRIDGE_MARKER}`,
    `      name: ${JSON.stringify(ctx.bridgeCommand)}`,
    `      deferInOrca: ${ctx.deferInOrca}`
  ].join('\n')
  const next = upsertManagedBlock(working, block)
  const changed = next !== existing
  if (changed) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, next, 'utf8')
  }

  return { target: 'dsh', installed: true, changed, filesTouched: [path], conflicts, warnings }
}

export function uninstallDsh(ctx: TargetContext): TargetUninstallResult {
  const path = join(ctx.dshHomeDir, 'cordis.patch.yml')
  if (!existsSync(path)) {
    return { target: 'dsh', removed: true, changed: false, filesTouched: [], restoredConflicts: 0 }
  }
  const existing = readFileSync(path, 'utf8')
  const withoutBridge = stripManagedBlock(existing)
  const restored = unwrapDeferredBlocks(withoutBridge)
  const trimmed = restored.text.trim()
  const next = trimmed ? `${trimmed}\n` : '[]\n'
  const changed = next !== existing
  if (changed) {
    writeFileSync(path, next, 'utf8')
  }
  return {
    target: 'dsh',
    removed: true,
    changed,
    filesTouched: changed ? [path] : [],
    restoredConflicts: restored.restoredCount
  }
}

export function statusDsh(ctx: TargetContext): TargetStatusResult {
  const path = join(ctx.dshHomeDir, 'cordis.patch.yml')
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  return {
    target: 'dsh',
    detected: existsSync(ctx.dshHomeDir),
    installed: text.includes(MANAGED_START) && text.includes(ORCA_MEMORY_BRIDGE_MARKER),
    configPaths: [path],
    conflicts: detectDshConflicts(text, path)
  }
}

export function installCodex(ctx: TargetContext): TargetInstallResult {
  const hooksFile = join(ctx.homeDir, '.codex', 'hooks.json')
  const hooksCfg = readJsonObject(hooksFile)
  const hooksObj = isRecord(hooksCfg.hooks) ? hooksCfg.hooks : {}
  for (const [evName, hookEvent, timeout] of [
    ['SessionStart', 'session-start', 15],
    ['UserPromptSubmit', 'prompt', 15],
    ['Stop', 'stop', 30]
  ] as const) {
    const command = `${ctx.bridgeCommand} memory bridge --target codex --hook ${hookEvent} --marker ${ORCA_MEMORY_BRIDGE_MARKER}`
    hooksObj[evName] = mergeTaggedArrayEntry(hooksObj[evName], ORCA_MEMORY_BRIDGE_MARKER, {
      hooks: [{ type: 'command', command, timeout }]
    })
  }
  hooksCfg.hooks = hooksObj
  const hooksChanged = writeJsonObject(hooksFile, hooksCfg)

  const tomlFile = join(ctx.homeDir, '.codex', 'config.toml')
  const existingToml = existsSync(tomlFile) ? readFileSync(tomlFile, 'utf8') : ''
  const stripped = stripManagedBlock(existingToml)
  const needsHooksFeature =
    !/^\s*(codex_hooks|hooks)\s*=/m.test(stripped) && !/^\[features\]/m.test(stripped)
  const tomlLines = [
    '[mcp_servers.orca_memory_bridge]',
    `command = ${JSON.stringify(ctx.bridgeCommand)}`,
    `args = ["memory", "bridge-mcp", "--target", "codex", "--marker", ${JSON.stringify(ORCA_MEMORY_BRIDGE_MARKER)}]`
  ]
  if (needsHooksFeature) {
    tomlLines.push('', '[features]', 'hooks = true')
  }
  const nextToml = upsertManagedBlock(stripped, tomlLines.join('\n'))
  const tomlChanged = nextToml !== existingToml
  if (tomlChanged) {
    mkdirSync(dirname(tomlFile), { recursive: true })
    writeFileSync(tomlFile, nextToml, 'utf8')
  }

  return {
    target: 'codex',
    installed: true,
    changed: hooksChanged || tomlChanged,
    filesTouched: [hooksFile, tomlFile],
    conflicts: [],
    warnings: []
  }
}

export function uninstallCodex(ctx: TargetContext): TargetUninstallResult {
  const hooksFile = join(ctx.homeDir, '.codex', 'hooks.json')
  const tomlFile = join(ctx.homeDir, '.codex', 'config.toml')
  let changed = false
  const touched: string[] = []

  if (existsSync(hooksFile)) {
    const cfg = readJsonObject(hooksFile)
    const hooksObj = isRecord(cfg.hooks) ? cfg.hooks : undefined
    if (hooksObj) {
      for (const evName of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
        const kept = stripTaggedArrayEntry(hooksObj[evName], ORCA_MEMORY_BRIDGE_MARKER)
        if (kept.length > 0) {
          hooksObj[evName] = kept
        } else {
          delete hooksObj[evName]
        }
      }
      if (Object.keys(hooksObj).length === 0) {
        delete cfg.hooks
      }
    }
    if (writeJsonObject(hooksFile, cfg)) {
      changed = true
      touched.push(hooksFile)
    }
  }

  if (existsSync(tomlFile)) {
    const existing = readFileSync(tomlFile, 'utf8')
    const cleaned = stripManagedBlock(existing)
    const next = cleaned ? `${cleaned}\n` : ''
    if (next !== existing) {
      writeFileSync(tomlFile, next, 'utf8')
      changed = true
      touched.push(tomlFile)
    }
  }

  return { target: 'codex', removed: true, changed, filesTouched: touched, restoredConflicts: 0 }
}

export function statusCodex(ctx: TargetContext): TargetStatusResult {
  const hooksFile = join(ctx.homeDir, '.codex', 'hooks.json')
  const tomlFile = join(ctx.homeDir, '.codex', 'config.toml')
  const hooksText = existsSync(hooksFile) ? readFileSync(hooksFile, 'utf8') : ''
  const tomlText = existsSync(tomlFile) ? readFileSync(tomlFile, 'utf8') : ''
  return {
    target: 'codex',
    detected: existsSync(join(ctx.homeDir, '.codex')),
    installed: hooksText.includes(ORCA_MEMORY_BRIDGE_MARKER) || tomlText.includes(MANAGED_START),
    configPaths: [hooksFile, tomlFile],
    conflicts: []
  }
}
