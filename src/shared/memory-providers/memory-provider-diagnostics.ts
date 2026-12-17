import type { MemoryProviderCapabilities, MemoryProviderStatus } from './memory-provider-schemas'

export const MEMORY_PROVIDER_STATUS_FAILURE_KINDS = [
  'unreachable',
  'invalid_credentials',
  'missing_capability',
  'rate_limited',
  'misconfigured',
  'timeout',
  'unknown'
] as const
export type MemoryProviderStatusFailureKind = (typeof MEMORY_PROVIDER_STATUS_FAILURE_KINDS)[number]

export const MEMORY_PROVIDER_DIAGNOSIS_CLASSES = [
  'healthy',
  'unreachable',
  'invalid_credentials',
  'missing_capability',
  'unconfigured',
  'degraded',
  'error'
] as const
export type MemoryProviderDiagnosisClass = (typeof MEMORY_PROVIDER_DIAGNOSIS_CLASSES)[number]

const INVALID_CREDENTIALS_PATTERN =
  /\b(?:401|403)\b|unauthori[sz]ed|forbidden|invalid[\s_-]*(?:api[\s_-]*)?(?:key|token|credential|credentials|secret)|authentication failed|bad credentials|permission denied/i
const UNREACHABLE_PATTERN =
  /\b(?:408|502|503|504)\b|timed?[\s_-]*out|timeout|econnrefused|econnreset|enotfound|eai_again|fetch failed|network (?:error|unreachable|failure)|unreachable|socket hang up|service unavailable|failed to fetch/i
const SECRET_KEY_PATTERN =
  /^(?:secret|password|passwd|api[_-]?key|root[_-]?key|bot[_-]?key|access[_-]?token|refresh[_-]?token|authorization)$/i
const MAX_MESSAGE_CHARS = 1_000

export type MemoryProviderRedactionOptions = {
  secretValues?: readonly (string | null | undefined)[]
  secretKeys?: readonly string[]
}

export function listSupportedMemoryProviderCapabilities(
  capabilities: MemoryProviderCapabilities
): string[] {
  return Object.entries(capabilities)
    .filter(([, enabled]) => enabled === true)
    .map(([key]) => key)
}

export function redactMemoryProviderSecrets(
  text: string,
  options: MemoryProviderRedactionOptions = {}
): string {
  let redacted = text
  for (const value of options.secretValues ?? []) {
    if (typeof value !== 'string' || value.length === 0) {
      continue
    }
    redacted = redacted.split(value).join('[redacted]')
  }
  return redacted
}

function sanitizeDetailValue(
  value: unknown,
  secretKeySet: ReadonlySet<string>,
  options: MemoryProviderRedactionOptions,
  seen: WeakSet<object>,
  depth: number
): unknown {
  if (typeof value === 'string') {
    return redactMemoryProviderSecrets(value, options).slice(0, MAX_MESSAGE_CHARS)
  }
  if (typeof value !== 'object' || value === null) {
    return value
  }
  if (depth >= 8) {
    return '[truncated]'
  }
  if (seen.has(value)) {
    return '[circular]'
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDetailValue(item, secretKeySet, options, seen, depth + 1))
  }
  const sanitized: Record<string, unknown> = {}
  for (const [key, nested] of Object.entries(value)) {
    if (secretKeySet.has(key) || SECRET_KEY_PATTERN.test(key)) {
      continue
    }
    sanitized[key] = sanitizeDetailValue(nested, secretKeySet, options, seen, depth + 1)
  }
  return sanitized
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return values.some((entry) => entry === value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeFailureKind(value: unknown): MemoryProviderStatusFailureKind | undefined {
  return isOneOf(MEMORY_PROVIDER_STATUS_FAILURE_KINDS, value) ? value : undefined
}

export function sanitizeMemoryProviderStatus(
  status: MemoryProviderStatus,
  options: MemoryProviderRedactionOptions = {}
): MemoryProviderStatus {
  const secretKeySet = new Set(options.secretKeys ?? [])
  const state = ['connected', 'degraded', 'unconfigured', 'error'].includes(status.state)
    ? status.state
    : 'error'
  const failureKind = normalizeFailureKind(status.failureKind)
  const sanitized: MemoryProviderStatus = {
    ok: Boolean(status.ok),
    state
  }
  if (typeof status.message === 'string') {
    sanitized.message = redactMemoryProviderSecrets(status.message, options).slice(
      0,
      MAX_MESSAGE_CHARS
    )
  }
  if (
    typeof status.latencyMs === 'number' &&
    Number.isFinite(status.latencyMs) &&
    status.latencyMs >= 0
  ) {
    sanitized.latencyMs = status.latencyMs
  }
  if (failureKind) {
    sanitized.failureKind = failureKind
  }
  if (isRecord(status.details)) {
    const details = sanitizeDetailValue(status.details, secretKeySet, options, new WeakSet(), 0)
    if (isRecord(details)) {
      sanitized.details = details
    }
  }
  return sanitized
}

export function classifyMemoryProviderStatus(input: {
  status: MemoryProviderStatus
  capabilitiesDeclared: boolean
}): MemoryProviderDiagnosisClass {
  const { status, capabilitiesDeclared } = input
  const failureKind = normalizeFailureKind(status.failureKind)
  const message = status.message ?? ''
  if (status.state === 'unconfigured') {
    if (failureKind === 'invalid_credentials') {
      return 'invalid_credentials'
    }
    if (failureKind === 'unreachable' || failureKind === 'timeout') {
      return 'unreachable'
    }
    return 'unconfigured'
  }
  if (!status.ok || status.state === 'error') {
    if (failureKind === 'invalid_credentials') {
      return 'invalid_credentials'
    }
    if (failureKind === 'unreachable' || failureKind === 'timeout') {
      return 'unreachable'
    }
    if (failureKind === 'missing_capability') {
      return 'missing_capability'
    }
    if (INVALID_CREDENTIALS_PATTERN.test(message)) {
      return 'invalid_credentials'
    }
    if (UNREACHABLE_PATTERN.test(message)) {
      return 'unreachable'
    }
    return 'error'
  }
  if (status.state === 'degraded') {
    if (failureKind === 'invalid_credentials' || INVALID_CREDENTIALS_PATTERN.test(message)) {
      return 'invalid_credentials'
    }
    if (
      failureKind === 'unreachable' ||
      failureKind === 'timeout' ||
      UNREACHABLE_PATTERN.test(message)
    ) {
      return 'unreachable'
    }
    if (failureKind === 'missing_capability' || !capabilitiesDeclared) {
      return 'missing_capability'
    }
    return 'degraded'
  }
  if (failureKind === 'invalid_credentials') {
    return 'invalid_credentials'
  }
  if (failureKind === 'unreachable' || failureKind === 'timeout') {
    return 'unreachable'
  }
  if (!capabilitiesDeclared) {
    return 'missing_capability'
  }
  return 'healthy'
}

export function isMemoryProviderDiagnosisClass(
  value: unknown
): value is MemoryProviderDiagnosisClass {
  return isOneOf(MEMORY_PROVIDER_DIAGNOSIS_CLASSES, value)
}
