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
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function writeJsonObject(filePath: string, data: Record<string, unknown>): boolean {
  const next = `${JSON.stringify(data, null, 2)}\n`
  const prev = existsSync(filePath) ? readFileSync(filePath, 'utf8') : null
  if (prev === next) {
    return false
  }
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, next, 'utf8')
  return true
}

export function mergeTaggedArrayEntry(
  existing: unknown,
  marker: string,
  entry: Record<string, unknown>
): Record<string, unknown>[] {
  const list = Array.isArray(existing) ? existing.filter(isRecord) : []
  const kept = list.filter((item) => !JSON.stringify(item).includes(marker))
  return [...kept, entry]
}

export function stripTaggedArrayEntry(
  existing: unknown,
  marker: string
): Record<string, unknown>[] {
  if (!Array.isArray(existing)) {
    return []
  }
  return existing.filter(isRecord).filter((item) => !JSON.stringify(item).includes(marker))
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
