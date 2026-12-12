import { fstatSync, readFileSync } from 'node:fs'
import type {
  InstallMemoryBridgeReport,
  StatusMemoryBridgeReport,
  UninstallMemoryBridgeReport
} from './installer'
import { isRecord } from './managed-blocks'

export function formatInstallReport(report: InstallMemoryBridgeReport): string {
  const lines = [`Config: ${report.configPath}`]
  for (const r of report.results) {
    const state = r.changed ? 'installed' : 'up-to-date'
    lines.push(`  ${r.target.padEnd(8)} ${state} (${r.filesTouched.join(', ')})`)
    for (const warning of r.warnings) {
      lines.push(`    warning: ${warning}`)
    }
  }
  return lines.join('\n')
}

export function formatUninstallReport(report: UninstallMemoryBridgeReport): string {
  return report.results
    .map((r) => {
      const suffix =
        r.restoredConflicts > 0 ? ` (restored ${r.restoredConflicts} conflict block(s))` : ''
      return `  ${r.target.padEnd(8)} ${r.changed ? 'removed' : 'clean'}${suffix}`
    })
    .join('\n')
}

export function formatStatusReport(report: StatusMemoryBridgeReport): string {
  const lines = [
    report.config
      ? `Bridge config: provider=${report.config.provider} endpoint=${report.config.endpoint} deferInOrca=${report.config.deferInOrca}`
      : 'Bridge config: not configured'
  ]
  for (const t of report.targets) {
    const state = t.installed ? 'installed' : t.detected ? 'detected (not installed)' : 'absent'
    lines.push(`  ${t.target.padEnd(8)} ${state}`)
  }
  for (const c of report.conflicts) {
    lines.push(`  conflict [${c.target}] ${c.plugin} deferred=${c.deferred}: ${c.detail}`)
  }
  return lines.join('\n')
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

export async function readOptionalStdinJson(): Promise<Record<string, unknown> | null> {
  if (process.stdin.isTTY || process.stdin.readableEnded) {
    return null
  }
  try {
    const stat = fstatSync(0)
    if (stat.isFile()) {
      return parseJsonObject(readFileSync(0, 'utf8'))
    }
    if (!stat.isFIFO() && !stat.isSocket()) {
      return null
    }
  } catch {
    return null
  }
  return await new Promise((resolve) => {
    const chunks: Buffer[] = []
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (value: Record<string, unknown> | null) => {
      if (settled) {
        return
      }
      settled = true
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      process.stdin.off('data', onData)
      process.stdin.off('end', onEnd)
      process.stdin.off('error', onError)
      process.stdin.pause()
      resolve(value)
    }
    const onEnd = () => finish(parseJsonObject(Buffer.concat(chunks).toString('utf8')))
    const onData = (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      timer = setTimeout(onEnd, 150)
    }
    const onError = () => finish(null)
    timer = setTimeout(() => finish(null), 50)
    process.stdin.on('data', onData)
    process.stdin.on('end', onEnd)
    process.stdin.on('error', onError)
    process.stdin.resume()
  })
}

export function parseStdinMessages(
  payload: Record<string, unknown> | null
): { role: 'user' | 'assistant' | 'system'; content: string }[] | undefined {
  if (!payload || !Array.isArray(payload.messages)) {
    return undefined
  }
  const messages: { role: 'user' | 'assistant' | 'system'; content: string }[] = []
  for (const entry of payload.messages) {
    if (!isRecord(entry) || typeof entry.content !== 'string') {
      continue
    }
    const role =
      entry.role === 'assistant' || entry.role === 'system' || entry.role === 'user'
        ? entry.role
        : 'user'
    messages.push({ role, content: entry.content })
  }
  return messages.length > 0 ? messages : undefined
}
