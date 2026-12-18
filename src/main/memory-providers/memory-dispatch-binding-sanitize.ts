import { createHash } from 'node:crypto'
import type { MemorySessionMcpConfig } from '../../shared/memory-providers/memory-provider-schemas'
import type { MemoryProviderConfigRecord } from '../../shared/memory-providers/memory-provider-interface'
import { sameMcpUpstreamConfig } from './memory-upstream-config-match'

export const SESSION_SCOPED_HEADER_VALUE = '<session-scoped>'
const SESSION_SCOPED_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie'
])
const SENSITIVE_HEADER_NAME =
  /token|secret|password|passwd|api[_-]?key|credential|auth|cookie|(?:^|[-_])key$/i
const SECRET_CONFIG_KEY =
  /token|secret|password|passwd|api[_-]?key|bot[_-]?key|private[_-]?key|credential/i

function digest(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

function sanitizeRecord(
  record: Record<string, string> | undefined,
  sessionHeaders: boolean
): Record<string, string> | undefined {
  if (!record) {
    return undefined
  }
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(record)) {
    if (sessionHeaders && SESSION_SCOPED_HEADERS.has(key.toLowerCase())) {
      out[key] = SESSION_SCOPED_HEADER_VALUE
    } else if (sessionHeaders && SENSITIVE_HEADER_NAME.test(key)) {
      out[key] = digest(value)
    } else {
      out[key] = value
    }
  }
  return out
}

export function sanitizeMcpUpstreamConfig(
  upstream: MemorySessionMcpConfig
): MemorySessionMcpConfig {
  return {
    ...upstream,
    ...(upstream.headers ? { headers: sanitizeRecord(upstream.headers, true) } : {}),
    ...(upstream.env
      ? {
          env: Object.fromEntries(
            Object.entries(upstream.env).map(([key, value]) => [key, digest(value)])
          )
        }
      : {}),
    ...(upstream.args ? { args: upstream.args.map(digest) } : {})
  }
}

function sameSanitizedRecord(
  current: Record<string, string> | undefined,
  snapshot: Record<string, string> | undefined,
  sessionHeaders: boolean
): boolean {
  const currentKeys = Object.keys(current ?? {}).sort()
  const snapshotKeys = Object.keys(snapshot ?? {}).sort()
  if (currentKeys.length !== snapshotKeys.length) {
    return false
  }
  return currentKeys.every((key, index) => {
    if (key !== snapshotKeys[index]) {
      return false
    }
    const live = current?.[key]
    if (sessionHeaders && SESSION_SCOPED_HEADERS.has(key.toLowerCase())) {
      return typeof live === 'string' && live.length > 0
    }
    const expected = snapshot?.[key]
    if (typeof live !== 'string' || expected === undefined) {
      return false
    }
    return expected.startsWith('sha256:') ? digest(live) === expected : live === expected
  })
}

function sameSanitizedArgs(current: string[] | undefined, snapshot: string[] | undefined): boolean {
  if (!current || !snapshot) {
    return current === snapshot
  }
  return (
    current.length === snapshot.length &&
    current.every((value, index) => digest(value) === snapshot[index])
  )
}

export function sameDispatchUpstreamConfig(
  current: MemorySessionMcpConfig,
  snapshot: MemorySessionMcpConfig
): boolean {
  const structural = (config: MemorySessionMcpConfig): MemorySessionMcpConfig => ({
    ...config,
    args: [],
    env: undefined,
    headers: undefined
  })
  return (
    sameMcpUpstreamConfig(structural(current), structural(snapshot)) &&
    sameSanitizedArgs(current.args, snapshot.args) &&
    sameSanitizedRecord(current.env, snapshot.env, false) &&
    sameSanitizedRecord(current.headers, snapshot.headers, true)
  )
}

export function sanitizeDispatchBotConfig(
  botConfig: MemoryProviderConfigRecord
): MemoryProviderConfigRecord {
  const out: MemoryProviderConfigRecord = {}
  for (const [key, value] of Object.entries(botConfig)) {
    if (!SECRET_CONFIG_KEY.test(key)) {
      out[key] = value
    }
  }
  return out
}
