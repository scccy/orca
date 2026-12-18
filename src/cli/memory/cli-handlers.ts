import {
  getOptionalStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { readOrcaCliVersion } from '../cli-version'
import type { CommandHandler } from '../dispatch/dispatch'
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
import { getMemoryBridgeStatus, installMemoryBridge, uninstallMemoryBridge } from './installer'
import { shouldDeferInOrca } from './project-identity'
import { formatMemoryDispatchResult, formatMemoryProjectResult } from './memory-project-output'
import {
  rejectRemoteMemoryFlags,
  requireCliTarget,
  requireHookEvent,
  resolveTargetsFlag,
  validateEndpointFlag
} from './memory-command-flags'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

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
  },
  'memory project': async ({ flags, json, client }) => {
    rejectRemoteMemoryFlags(flags, 'project')
    const action = getRequiredStringFlag(flags, 'action')
    const providerId = getRequiredStringFlag(flags, 'provider')
    const callerSessionId = readInjectedAgentSessionId()
    if (!callerSessionId) {
      throw new RuntimeClientError(
        'invalid_argument',
        "Run `orca memory project` from a PRBot's own chat."
      )
    }
    const kbId = getPresentNonBlankStringFlag(flags, 'kb')
    const base = {
      providerId,
      callerSessionId,
      ...(kbId ? { kbId } : {})
    }
    let method: string
    let params: Record<string, unknown>
    switch (action) {
      case 'list-kbs': {
        method = 'memoryProviders.listProjectKbs'
        params = { providerId, callerSessionId }
        break
      }
      case 'create-kb': {
        method = 'memoryProviders.createProjectKb'
        params = { providerId, callerSessionId }
        break
      }
      case 'list': {
        method = 'memoryProviders.listProjectDocuments'
        const query = getPresentNonBlankStringFlag(flags, 'query')
        params = { ...base, ...(query ? { query } : {}) }
        break
      }
      case 'get': {
        method = 'memoryProviders.getProjectDocument'
        params = { ...base, documentId: getRequiredStringFlag(flags, 'document') }
        break
      }
      case 'create': {
        method = 'memoryProviders.createProjectDocument'
        const path = getPresentNonBlankStringFlag(flags, 'path')
        params = {
          ...base,
          title: getRequiredStringFlag(flags, 'title'),
          content: getRequiredStringFlag(flags, 'content'),
          ...(path ? { path } : {})
        }
        break
      }
      case 'update': {
        method = 'memoryProviders.updateProjectDocument'
        const title = getPresentNonBlankStringFlag(flags, 'title')
        const content = getPresentNonBlankStringFlag(flags, 'content')
        const path = getPresentNonBlankStringFlag(flags, 'path')
        params = {
          ...base,
          documentId: getRequiredStringFlag(flags, 'document'),
          ...(title !== undefined ? { title } : {}),
          ...(content !== undefined ? { content } : {}),
          ...(path !== undefined ? { path } : {})
        }
        break
      }
      case 'delete': {
        method = 'memoryProviders.deleteProjectDocument'
        params = { ...base, documentId: getRequiredStringFlag(flags, 'document') }
        break
      }
      case 'delete-kb': {
        method = 'memoryProviders.deleteProjectKb'
        params = base
        break
      }
      case 'bind': {
        method = 'memoryProviders.bindProjectKb'
        const permission = getPresentNonBlankStringFlag(flags, 'permission')
        const botId = getPresentNonBlankStringFlag(flags, 'bot')
        params = {
          ...base,
          ...(permission ? { permission } : {}),
          ...(botId ? { botId } : {})
        }
        break
      }
      case 'unbind': {
        method = 'memoryProviders.unbindProjectKb'
        const botId = getPresentNonBlankStringFlag(flags, 'bot')
        params = { ...base, ...(botId ? { botId } : {}) }
        break
      }
      default:
        throw new RuntimeClientError(
          'invalid_argument',
          `Unsupported memory project action "${action}". Allowed: list-kbs, create-kb, list, get, create, update, delete, delete-kb, bind, unbind`
        )
    }
    const response = await client.call(method, params)
    writeStdoutLine(
      json
        ? JSON.stringify(response.result, null, 2)
        : formatMemoryProjectResult(action, response.result)
    )
  },
  'memory dispatch': async ({ flags, json, client }) => {
    rejectRemoteMemoryFlags(flags, 'dispatch')
    const dispatchId = getRequiredStringFlag(flags, 'dispatch')
    if (!readInjectedAgentSessionId()) {
      throw new RuntimeClientError(
        'invalid_argument',
        "Run `orca memory dispatch` from the dispatch main Bot's own chat."
      )
    }
    const response = await client.call('memoryProviders.dispatchTools', { dispatchId })
    writeStdoutLine(
      json ? JSON.stringify(response.result, null, 2) : formatMemoryDispatchResult(response.result)
    )
  }
}
