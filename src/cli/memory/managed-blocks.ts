import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const MANAGED_START = '# ORCA_MEMORY_BRIDGE_START'
export const MANAGED_END = '# ORCA_MEMORY_BRIDGE_END'
export const DEFERRED_START = '# ORCA_MEMORY_DEFERRED_START'
export const DEFERRED_END = '# ORCA_MEMORY_DEFERRED_END'

const MANAGED_BLOCK_RE = new RegExp(`\\n?${MANAGED_START}[\\s\\S]*?${MANAGED_END}\\n?`, 'g')
const DEFERRED_BLOCK_RE = new RegExp(`${DEFERRED_START}\\n([\\s\\S]*?)\\n${DEFERRED_END}`, 'g')

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readJsonObject(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) {
    return {}
  }
  const raw = readFileSync(filePath, 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`Invalid JSON in ${filePath}; refusing to overwrite`)
  }
  if (!isRecord(parsed)) {
    throw new Error(`Expected a JSON object in ${filePath}; refusing to overwrite`)
  }
  return parsed
}

// Plan all requested targets before touching any files. Direct adapter calls still write immediately.
export function writeConfigText(
  filePath: string,
  next: string,
  pending?: Map<string, string>
): void {
  if (pending) {
    pending.set(filePath, next)
    return
  }
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, next, 'utf8')
}

export function writeJsonObject(
  filePath: string,
  data: Record<string, unknown>,
  pending?: Map<string, string>
): boolean {
  const next = `${JSON.stringify(data, null, 2)}\n`
  const prev = existsSync(filePath) ? readFileSync(filePath, 'utf8') : null
  if (prev === next) {
    return false
  }
  writeConfigText(filePath, next, pending)
  return true
}

export function optionalObject(value: unknown, path: string): Record<string, unknown> {
  if (value === undefined) {
    return {}
  }
  if (!isRecord(value)) {
    throw new Error(`Expected an object in ${path}; refusing to overwrite`)
  }
  return value
}

export function mergeTaggedArrayEntry(
  existing: unknown,
  marker: string,
  entry: Record<string, unknown>
): Record<string, unknown>[] {
  return [...stripTaggedArrayEntry(existing, marker), entry]
}

export function stripTaggedArrayEntry(
  existing: unknown,
  marker: string
): Record<string, unknown>[] {
  if (existing === undefined) {
    return []
  }
  if (!Array.isArray(existing) || !existing.every(isRecord)) {
    throw new Error('Expected a hook array of objects; refusing to overwrite')
  }
  const managed = (hook: unknown): boolean =>
    isRecord(hook) &&
    typeof hook.command === 'string' &&
    hook.command.includes(' memory bridge --target ') &&
    hook.command.endsWith(` --marker ${marker}`)
  return existing.flatMap((item) => {
    if (managed(item)) {
      return []
    }
    if (!Array.isArray(item.hooks)) {
      return [item]
    }
    const hooks = item.hooks.filter((hook: unknown) => !managed(hook))
    if (hooks.length === item.hooks.length) {
      return [item]
    }
    return hooks.length ? [{ ...item, hooks }] : []
  })
}

export function removeManagedHooks(
  config: Record<string, unknown>,
  nested: boolean,
  events: string[],
  marker: string
): boolean {
  const hooks = nested ? optionalObject(config.hooks, 'hooks') : config
  let changed = false
  for (const name of events) {
    const current = hooks[name]
    const kept = stripTaggedArrayEntry(current, marker)
    if (!Array.isArray(current)) {
      continue
    }
    if (kept.length === current.length && kept.every((item, i) => item === current[i])) {
      continue
    }
    changed = true
    if (kept.length) {
      hooks[name] = kept
    } else {
      delete hooks[name]
    }
  }
  if (changed && nested && Object.keys(hooks).length === 0) {
    delete config.hooks
  }
  return changed
}

export function hasManagedBlock(text: string): boolean {
  return text.search(MANAGED_BLOCK_RE) !== -1
}

export function stripManagedBlock(text: string): string {
  return text.replace(MANAGED_BLOCK_RE, '\n').trim()
}

export function upsertManagedBlock(existing: string, blockBody: string): string {
  const cleaned = stripManagedBlock(existing)
  const block = `${MANAGED_START}\n${blockBody.trimEnd()}\n${MANAGED_END}\n`
  return cleaned ? `${cleaned}\n\n${block}` : block
}

export function wrapLinesAsDeferred(content: string): string {
  const commented = content
    .split('\n')
    .map((line) => `# ${line}`)
    .join('\n')
  return `${DEFERRED_START}\n${commented}\n${DEFERRED_END}`
}

export function unwrapDeferredBlocks(text: string): { text: string; restoredCount: number } {
  let restoredCount = 0
  const next = text.replace(DEFERRED_BLOCK_RE, (_full, inner: string) => {
    restoredCount += 1
    return inner
      .split('\n')
      .map((line) => (line.startsWith('# ') ? line.slice(2) : line))
      .join('\n')
  })
  return { text: next, restoredCount }
}
