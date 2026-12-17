import {
  getOptionalStringFlag,
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { readOrcaCliVersion } from '../cli-version'
import type { CommandHandler } from '../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { isLocalEnvironmentSelector } from '../hosts/local-environment-selector'
import { writeStdoutLine } from '../output/stdout-line'
import { RuntimeClientError } from '../runtime/connection/types'
import { readBridgeConfig, runMemoryBridgeHook } from './bridge-runtime'
import {
  formatInstallReport,
  formatStatusReport,
  formatUninstallReport,
  parseStdinMessages,
  readOptionalStdinJson
} from './cli-handler-io'
import {
  getMemoryBridgeStatus,
  installMemoryBridge,
  parseTargetsOption,
  uninstallMemoryBridge
} from './installer'
import { shouldDeferInOrca } from './project-identity'
import { MEMORY_CLI_TARGETS, type BridgeHookEvent, type MemoryCliTarget } from './types'

const BRIDGE_HOOK_EVENTS: readonly BridgeHookEvent[] = ['session-start', 'prompt', 'stop']

function rejectRemoteMemoryFlags(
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

function resolveTargetsFlag(flags: Map<string, string | boolean>): MemoryCliTarget[] | undefined {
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

function requireCliTarget(flags: Map<string, string | boolean>): MemoryCliTarget {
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

function requireHookEvent(flags: Map<string, string | boolean>): BridgeHookEvent {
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

function validateEndpointFlag(flags: Map<string, string | boolean>): string | undefined {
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

export const MEMORY_HANDLERS: Record<string, CommandHandler> = {
  'memory install': async ({ flags, json }) => {
    rejectRemoteMemoryFlags(flags, 'install')
    const targets = resolveTargetsFlag(flags)
    const endpoint = validateEndpointFlag(flags)
    const report = installMemoryBridge({
      ...(targets ? { targets } : {}),
      ...(flags.has('defer-in-orca') ? { deferInOrca: true } : {}),
      ...(flags.has('defer-official-dsh') ? { deferOfficialDsh: true } : {}),
      ...(getPresentNonBlankStringFlag(flags, 'provider')
        ? { provider: getPresentNonBlankStringFlag(flags, 'provider') }
        : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(getPresentNonBlankStringFlag(flags, 'home-dir')
        ? { homeDir: getPresentNonBlankStringFlag(flags, 'home-dir') }
        : {}),
      ...(getPresentNonBlankStringFlag(flags, 'dsh-home')
        ? { dshHomeDir: getPresentNonBlankStringFlag(flags, 'dsh-home') }
        : {}),
      ...(getPresentNonBlankStringFlag(flags, 'bridge-cmd')
        ? { bridgeCommand: getPresentNonBlankStringFlag(flags, 'bridge-cmd') }
        : {})
    })
    writeStdoutLine(json ? JSON.stringify(report, null, 2) : formatInstallReport(report))
  },
  'memory uninstall': async ({ flags, json }) => {
    rejectRemoteMemoryFlags(flags, 'uninstall')
    const targets = resolveTargetsFlag(flags)
    const report = uninstallMemoryBridge({
      ...(targets ? { targets } : {}),
      ...(getPresentNonBlankStringFlag(flags, 'home-dir')
        ? { homeDir: getPresentNonBlankStringFlag(flags, 'home-dir') }
        : {}),
      ...(getPresentNonBlankStringFlag(flags, 'dsh-home')
        ? { dshHomeDir: getPresentNonBlankStringFlag(flags, 'dsh-home') }
        : {})
    })
    writeStdoutLine(json ? JSON.stringify(report, null, 2) : formatUninstallReport(report))
  },
  'memory status': async ({ flags, json }) => {
    rejectRemoteMemoryFlags(flags, 'status')
    const targets = resolveTargetsFlag(flags)
    const report = getMemoryBridgeStatus({
      ...(targets ? { targets } : {}),
      ...(getPresentNonBlankStringFlag(flags, 'home-dir')
        ? { homeDir: getPresentNonBlankStringFlag(flags, 'home-dir') }
        : {}),
      ...(getPresentNonBlankStringFlag(flags, 'dsh-home')
        ? { dshHomeDir: getPresentNonBlankStringFlag(flags, 'dsh-home') }
        : {})
    })
    writeStdoutLine(json ? JSON.stringify(report, null, 2) : formatStatusReport(report))
  },
  'memory bridge': async ({ flags, cwd, json }) => {
    rejectRemoteMemoryFlags(flags, 'bridge')
    const target = requireCliTarget(flags)
    const event = requireHookEvent(flags)
    getPresentNonBlankStringFlag(flags, 'marker')
    const homeDir = getPresentNonBlankStringFlag(flags, 'home-dir')
    const cfg = readBridgeConfig(homeDir)
    const deferInOrca = cfg?.deferInOrca ?? true
    const stdinPayload = shouldDeferInOrca(process.env, deferInOrca)
      ? null
      : await readOptionalStdinJson()
    const resolvedCwd =
      getPresentNonBlankStringFlag(flags, 'cwd') ??
      (stdinPayload && typeof stdinPayload.cwd === 'string' ? stdinPayload.cwd : undefined) ??
      cwd
    const resolvedPrompt =
      getOptionalStringFlag(flags, 'prompt') ??
      (stdinPayload && typeof stdinPayload.prompt === 'string' ? stdinPayload.prompt : undefined)
    const resolvedSessionId =
      getPresentNonBlankStringFlag(flags, 'session-id') ??
      (stdinPayload && typeof stdinPayload.sessionId === 'string'
        ? stdinPayload.sessionId
        : stdinPayload && typeof stdinPayload.session_id === 'string'
          ? stdinPayload.session_id
          : undefined)
    const result = await runMemoryBridgeHook({
      event,
      target,
      cwd: resolvedCwd,
      ...(resolvedPrompt !== undefined ? { prompt: resolvedPrompt } : {}),
      ...(parseStdinMessages(stdinPayload) ? { messages: parseStdinMessages(stdinPayload) } : {}),
      ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
      ...(homeDir ? { homeDir } : {})
    })
    if (json) {
      writeStdoutLine(JSON.stringify(result, null, 2))
      return
    }
    if (!result.deferred && result.injectedContext) {
      writeStdoutLine(result.injectedContext)
    }
  },
  'memory bridge-mcp': async ({ flags }) => {
    rejectRemoteMemoryFlags(flags, 'bridge-mcp')
    requireCliTarget(flags)
    getPresentNonBlankStringFlag(flags, 'marker')
    const { serveNoTools } =
      await import('../../main/mcp-servers/agent-files/mcp-connect-bridge.js')
    await serveNoTools(readOrcaCliVersion() ?? '0.0.0')
  }
}
