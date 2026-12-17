import {
  getOptionalStringFlag,
  getPresentNonBlankRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { isLocalEnvironmentSelector } from '../hosts/local-environment-selector'
import { RuntimeClientError } from '../runtime/connection/types'
import { parseTargetsOption } from './installer'
import { MEMORY_CLI_TARGETS, type BridgeHookEvent, type MemoryCliTarget } from './types'

const BRIDGE_HOOK_EVENTS: readonly BridgeHookEvent[] = ['session-start', 'prompt', 'stop']

export function rejectRemoteMemoryFlags(
  flags: ReadonlyMap<string, string | boolean>,
  commandName: string
): void {
  const remaining = new Map(flags)
  if (isLocalEnvironmentSelector(remaining.get('environment'))) {
    remaining.delete('environment')
  }
  rejectRemoteSelectionFlags(remaining, `orca memory ${commandName}; it acts on this machine`, {
    nextSteps: [`Run \`orca memory ${commandName}\` locally without remote host flags.`]
  })
}

export function resolveTargetsFlag(
  flags: Map<string, string | boolean>
): MemoryCliTarget[] | undefined {
  const repeated = getPresentNonBlankRepeatedStringFlag(flags, 'targets')
  if (repeated.length === 0) {
    return undefined
  }
  const tokens = repeated.flatMap((part) => part.split(',')).map((part) => part.trim())
  if (tokens.some((part) => part.length === 0)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid --targets value "${repeated.join(', ')}". Allowed: ${MEMORY_CLI_TARGETS.join(', ')}`
    )
  }
  try {
    return parseTargetsOption(tokens.join(','))
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : String(error)
    )
  }
}

export function requireCliTarget(flags: Map<string, string | boolean>): MemoryCliTarget {
  const raw = getRequiredStringFlag(flags, 'target')
  try {
    return parseTargetsOption(raw)[0]
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : String(error)
    )
  }
}

export function requireHookEvent(flags: Map<string, string | boolean>): BridgeHookEvent {
  const hook = getRequiredStringFlag(flags, 'hook')
  if (BRIDGE_HOOK_EVENTS.some((entry) => entry === hook)) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guarded against BRIDGE_HOOK_EVENTS allowlist.
    return hook as BridgeHookEvent
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `Unsupported --hook "${hook}". Allowed: ${BRIDGE_HOOK_EVENTS.join(', ')}`
  )
}

export function validateEndpointFlag(flags: Map<string, string | boolean>): string | undefined {
  const raw = getOptionalStringFlag(flags, 'endpoint')
  if (raw === undefined) {
    return undefined
  }
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('unsupported protocol')
    }
    return raw
  } catch {
    throw new RuntimeClientError('invalid_argument', `--endpoint must be an http(s) URL: ${raw}`)
  }
}
