import { mkdtemp, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { tokenizeStartupCommand } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { withTerminalMcpServers } from '../mcp-servers/terminal/terminal-mcp-launch'
import { ORCA_MEMORY_MCP_TOKEN_ENV } from './memory-session-mcp-tools'
import { adoptTerminalWorkerMemory } from '../runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import { setupHarness } from './worker-memory-test-harness'
import {
  cleanupWorkerMemoryTestResources,
  isRecord,
  mcpCall,
  tempDirs,
  toRpcBody,
  unwrapRpc
} from './worker-memory-test-support'

afterEach(cleanupWorkerMemoryTestResources)

describe('ORCA-43..48 worker memory host path', () => {
  it('continues a same-Bot terminal memory channel across dispatches with audit, live permissions, and revocation', async () => {
    const h = await setupHarness()
    try {
      const handle = 'term-shared-adopted-process'
      const firstBinding = await h.service.bindWorkerMemory({
        sessionId: 'terminal-worker:dispatch-a:first',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        launchDirectory: h.sharedDir
      })
      const toolsA = await h.service.resolveWorkerMemoryTools({
        binding: firstBinding,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      expect(
        (await mcpCall(toolsA, { tool: 'write', content: 'FIRST-DISPATCH-MARKER' })).status
      ).toBe(403)
      h.setIncarnation(handle)
      h.service.activateWorkerTerminalMemoryChannel(handle)
      expect(
        (await mcpCall(toolsA, { tool: 'write', content: 'FIRST-DISPATCH-MARKER' })).status
      ).toBe(200)
      expect(
        (await mcpCall(toolsA, { tool: 'recall', query: 'FIRST-DISPATCH-MARKER' })).json.items
      ).toEqual([expect.objectContaining({ content: 'FIRST-DISPATCH-MARKER' })])
      const channelBefore = h.service.getActiveWorkerTerminalMemoryChannel(handle)!
      expect(channelBefore.processIncarnation).toBe('pty-term-shared-adopted-process:inc-1')
      expect(channelBefore.audit.map((entry) => entry.event)).toEqual(['created'])

      // Normal dispatch completion with the terminal retained drops only dispatch-scoped auth.
      await h.service.releaseWorkerMemoryDispatch('dispatch-a', 'worker_released')
      expect(
        (await mcpCall(toolsA, { tool: 'recall', query: 'FIRST-DISPATCH-MARKER' })).status
      ).toBe(403)

      // Same Bot re-dispatch adopts the same terminal process directly, without spawning or new credentials.
      const runtimeWithCreate = {
        bots: { list: () => h.bots },
        memoryProviders: h.service,
        createTerminal: vi.fn()
      }
      const warning = await adoptTerminalWorkerMemory({
        runtime: runtimeWithCreate,
        dispatchId: 'dispatch-a2',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        agent: 'codex'
      })
      expect(warning).toBeUndefined()
      const activeAfterAdopt = h.service.workerBindings
        .listActive()
        .filter((entry) => entry.terminalHandle === handle)
      expect(activeAfterAdopt).toHaveLength(1)
      expect(activeAfterAdopt[0]).toMatchObject({ dispatchId: 'dispatch-a2', botId: 'bot-a' })
      expect(activeAfterAdopt[0]!.toolsUnavailableReason).toBeUndefined()
      expect(activeAfterAdopt[0]!.sessionId).not.toBe(firstBinding.sessionId)
      expect(h.service.workerBindings.active(firstBinding.sessionId)).toBeNull()
      const channelAfter = h.service.getActiveWorkerTerminalMemoryChannel(handle)!
      expect(channelAfter.id).toBe(channelBefore.id)
      expect(channelAfter.audit.map((entry) => entry.event)).toEqual(['created', 'continued'])
      expect(channelAfter.audit[1]).toMatchObject({
        dispatchId: 'dispatch-a2',
        sessionId: activeAfterAdopt[0]!.sessionId,
        fromDispatchId: 'dispatch-a',
        fromSessionId: firstBinding.sessionId
      })
      expect(
        (await mcpCall(toolsA, { tool: 'recall', query: 'FIRST-DISPATCH-MARKER' })).json.items
      ).toEqual([expect.objectContaining({ content: 'FIRST-DISPATCH-MARKER' })])
      expect(
        (await mcpCall(toolsA, { tool: 'write', content: 'SECOND-DISPATCH-MARKER' })).status
      ).toBe(200)
      expect(h.upstream.calls.at(-1)).toMatchObject({
        botId: 'bot-a',
        sessionId: activeAfterAdopt[0]!.sessionId,
        role: 'worker-dispatch'
      })
      expect(h.upstream.calls.at(-1)!.sessionId).not.toBe(firstBinding.sessionId)
      expect(JSON.stringify(h.upstream.calls.at(-1)!.scope)).not.toContain(firstBinding.sessionId)

      // Another authorized A Worker sees the new marker from the same Bot bank.
      const otherWorker = await h.service.bindWorkerMemory({
        sessionId: 'another-a-worker',
        dispatchId: 'dispatch-a2',
        botId: h.service.resolveDispatchBotId('dispatch-a2'),
        kind: 'structured',
        agent: 'codex',
        worktreeId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      const otherTools = await h.service.resolveWorkerMemoryTools({
        binding: otherWorker,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      expect(
        (await mcpCall(otherTools, { tool: 'recall', query: 'SECOND-DISPATCH-MARKER' })).json.items
      ).toEqual([expect.objectContaining({ content: 'SECOND-DISPATCH-MARKER' })])

      // Workers never inherit PRBot management permissions through the memory tool channel.
      const callsBeforeManagement = h.upstream.calls.length
      expect((await mcpCall(toolsA, { tool: 'delete_document' })).status).toBe(403)
      expect(h.upstream.calls.length).toBe(callsBeforeManagement)

      // Narrowing project ownership removes project scope while the Bot private bank stays usable.
      const botA = h.bots[0]!
      botA.projectId = undefined
      botA.externalMemory = { ...botA.externalMemory!, linkedProjectKeys: [] }
      const callsBeforeNarrow = h.upstream.calls.length
      expect(
        (await mcpCall(toolsA, { tool: 'write_project', content: 'NARROW-DENIED' })).status
      ).toBe(403)
      expect(h.upstream.calls.length).toBe(callsBeforeNarrow)
      expect((await mcpCall(toolsA, { tool: 'write', content: 'PRIVATE-STILL-OK' })).status).toBe(
        200
      )

      // Credential/bot revocation rejects the existing channel immediately.
      await h.service.revokeWorkerMemoryBot('bot-a', 'bot_credentials_changed')
      expect(
        (await mcpCall(toolsA, { tool: 'recall', query: 'SECOND-DISPATCH-MARKER' })).status
      ).toBe(401)
      expect(h.service.getActiveWorkerTerminalMemoryChannel(handle)).toBeUndefined()

      // Closing a terminal channel rejects immediately; adopting the same handle with no channel fails closed.
      const closedHandle = 'term-closed-live'
      const closedBinding = await h.service.bindWorkerMemory({
        sessionId: 'terminal-worker:dispatch-a2:closed',
        dispatchId: 'dispatch-a2',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: closedHandle,
        launchDirectory: h.sharedDir
      })
      const closedTools = await h.service.resolveWorkerMemoryTools({
        binding: closedBinding,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      h.setIncarnation(closedHandle)
      h.service.activateWorkerTerminalMemoryChannel(closedHandle)
      expect(
        (await mcpCall(closedTools, { tool: 'write', content: 'CLOSED-CHANNEL-MARKER' })).status
      ).toBe(200)
      h.service.revokeWorkerTerminalMemoryChannelByHandle(closedHandle, 'terminal_closed')
      expect(
        (await mcpCall(closedTools, { tool: 'recall', query: 'CLOSED-CHANNEL-MARKER' })).status
      ).toBe(401)
      const noChannelWarning = await adoptTerminalWorkerMemory({
        runtime: runtimeWithCreate,
        dispatchId: 'dispatch-a2',
        worktreeId: h.sharedDir,
        terminalHandle: closedHandle,
        agent: 'codex'
      })
      expect(noChannelWarning).toContain('adopted_process_no_hot_inject')
      expect(
        (await mcpCall(closedTools, { tool: 'recall', query: 'CLOSED-CHANNEL-MARKER' })).status
      ).toBe(401)
    } finally {
      await h.cleanup()
    }
  })

  it('revokes terminal channels cross-Bot, never revives old bearers, and keeps B isolated on takeover', async () => {
    const h = await setupHarness()
    try {
      const createTerminal = vi.fn(async () => ({
        handle: 'term-b-fresh-after-takeover',
        tabId: 'tab',
        paneKey: 'pane',
        ptyId: 'pty',
        worktreeId: h.sharedDir,
        title: 'worker-b',
        surface: 'background' as const
      }))
      const runtime = {
        bots: { list: () => h.bots },
        memoryProviders: h.service,
        createTerminal
      }
      const handle = 'term-cross-bot-process'
      const firstBinding = await h.service.bindWorkerMemory({
        sessionId: 'terminal-worker:dispatch-a:cross',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        launchDirectory: h.sharedDir
      })
      const oldTools = await h.service.resolveWorkerMemoryTools({
        binding: firstBinding,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      h.setIncarnation(handle)
      h.service.activateWorkerTerminalMemoryChannel(handle)
      expect(
        (await mcpCall(oldTools, { tool: 'write', content: 'CROSS-A-PRIVATE-MARKER' })).status
      ).toBe(200)

      // Cross-Bot takeover revokes A's channel permanently and leaves B without A's private content.
      const warning = await adoptTerminalWorkerMemory({
        runtime,
        dispatchId: 'dispatch-b',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        agent: 'codex'
      })
      expect(warning).toBe(
        'Memory tools unavailable for this worker terminal: adopted_process_cross_bot_memory_revoked'
      )
      expect(createTerminal).not.toHaveBeenCalled()
      const activeAfterAdopt = h.service.workerBindings
        .listActive()
        .filter((entry) => entry.terminalHandle === handle)
      expect(activeAfterAdopt).toHaveLength(1)
      expect(activeAfterAdopt[0]).toMatchObject({
        dispatchId: 'dispatch-b',
        botId: 'bot-b',
        toolsUnavailableReason: 'adopted_process_cross_bot_memory_revoked'
      })
      for (const body of [
        { tool: 'recall', query: 'CROSS-A-PRIVATE-MARKER' },
        { tool: 'recall', query: 'terminal-beta-baseline' },
        { tool: 'write', content: 'BANNED-OLD-TOKEN-WRITE' }
      ]) {
        expect((await mcpCall(oldTools, body)).status).toBe(401)
      }
      expect(JSON.stringify(h.upstream.banks.get('bank-bot-b') ?? [])).not.toContain(
        'BANNED-OLD-TOKEN-WRITE'
      )
      // B's new authorized channel only reads/writes B.
      const bBinding = await h.service.bindWorkerMemory({
        sessionId: 'terminal-worker:dispatch-b:fresh',
        dispatchId: 'dispatch-b',
        botId: 'bot-b',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: 'term-b-fresh-after-takeover',
        launchDirectory: h.sharedDir
      })
      h.setIncarnation('term-b-fresh-after-takeover')
      const bTools = await h.service.resolveWorkerMemoryTools({
        binding: bBinding,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      expect(
        (await mcpCall(bTools, { tool: 'recall', query: 'CROSS-A-PRIVATE-MARKER' })).json.items
      ).toEqual([])
      expect((await mcpCall(bTools, { tool: 'write', content: 'FRESH-B-MARKER' })).status).toBe(200)
      expect(
        (await mcpCall(bTools, { tool: 'recall', query: 'FRESH-B-MARKER' })).json.items
      ).toEqual([expect.objectContaining({ content: 'FRESH-B-MARKER' })])
      const aAfterB = await h.service.bindWorkerMemory({
        sessionId: 'a-worker-after-b-rejection',
        dispatchId: 'dispatch-a2',
        botId: 'bot-a',
        kind: 'structured',
        agent: 'codex',
        worktreeId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      const aAfterBTools = await h.service.resolveWorkerMemoryTools({
        binding: aAfterB,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      expect(
        (await mcpCall(aAfterBTools, { tool: 'recall', query: 'CROSS-A-PRIVATE-MARKER' })).json
          .items
      ).toEqual([expect.objectContaining({ content: 'CROSS-A-PRIVATE-MARKER' })])

      // Adopting the cross-Bot handle back to A still has no channel and never revives the old bearer.
      const backWarning = await adoptTerminalWorkerMemory({
        runtime,
        dispatchId: 'dispatch-a2',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        agent: 'codex'
      })
      expect(backWarning).toContain('adopted_process_no_hot_inject')
      expect(
        (await mcpCall(oldTools, { tool: 'recall', query: 'CROSS-A-PRIVATE-MARKER' })).status
      ).toBe(401)
      expect(
        (await mcpCall(oldTools, { tool: 'write', content: 'OLD-TOKEN-AFTER-REDISPATCH' })).status
      ).toBe(401)
      expect(JSON.stringify(h.upstream.banks.get('bank-bot-a') ?? [])).not.toContain(
        'OLD-TOKEN-AFTER-REDISPATCH'
      )
      expect(createTerminal).not.toHaveBeenCalled()

      // Forged dispatch identity binding is refused.
      await expect(
        h.service.bindWorkerMemory({
          sessionId: 'forged-channel-bind',
          dispatchId: 'dispatch-a2',
          botId: 'bot-b',
          kind: 'terminal',
          agent: 'codex',
          worktreeId: h.sharedDir,
          terminalHandle: 'term-forged',
          launchDirectory: h.sharedDir
        })
      ).rejects.toThrow('trusted dispatch identity')
    } finally {
      await h.cleanup()
    }
  })

  it('never lets a terminal channel exceed its original permission ceiling', async () => {
    const h = await setupHarness()
    try {
      const projectKey = (await h.service.scopeResolver.resolveProjectKeyForDirectory(h.sharedDir))
        .projectKey
      h.state.kbLinks = new Set([`bot-a:${projectKey}`])
      const botA = h.bots[0]!
      botA.projectId = undefined
      botA.externalMemory = { ...botA.externalMemory!, linkedProjectKeys: [projectKey] }
      const handle = 'term-ceiling'
      const binding = await h.service.bindWorkerMemory({
        sessionId: 'terminal-worker:dispatch-a:ceiling',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        launchDirectory: h.sharedDir
      })
      const tools = await h.service.resolveWorkerMemoryTools({
        binding,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      h.setIncarnation(handle)
      h.service.activateWorkerTerminalMemoryChannel(handle)
      expect(h.service.getActiveWorkerTerminalMemoryChannel(handle)?.ceiling).toMatchObject({
        botPrivate: 'none',
        botProject: 'none',
        projectShared: 'ro',
        sessionScratch: 'rw'
      })

      // The live scope would allow writes now, but the original channel ceiling keeps them closed.
      botA.projectId = 'proj-a'
      expect((await mcpCall(tools, { tool: 'write', content: 'CEILING-DENIED' })).status).toBe(403)
      expect(
        (await mcpCall(tools, { tool: 'write_project', content: 'CEILING-DENIED' })).status
      ).toBe(403)
      expect((await mcpCall(tools, { tool: 'recall', query: 'anything' })).status).toBe(200)
    } finally {
      await h.cleanup()
    }
  })

  it('expires an idle channel and continues a fresh DSH terminal channel for the same Bot', async () => {
    const h = await setupHarness()
    try {
      vi.useFakeTimers({ toFake: ['Date'] })
      const baseTime = Date.now()
      const expiryBinding = await h.service.bindWorkerMemory({
        sessionId: 'terminal-worker:dispatch-a:expiry',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: 'term-expiry',
        launchDirectory: h.sharedDir
      })
      const expiryTools = await h.service.resolveWorkerMemoryTools({
        binding: expiryBinding,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir,
        ttlMs: 1
      })
      h.setIncarnation('term-expiry')
      h.service.activateWorkerTerminalMemoryChannel('term-expiry')
      vi.setSystemTime(baseTime + 20)
      expect((await mcpCall(expiryTools, { tool: 'recall', query: 'anything' })).status).toBe(401)
      expect(h.service.getActiveWorkerTerminalMemoryChannel('term-expiry')).toBeUndefined()
      vi.useRealTimers()

      const userData = await mkdtemp(join(tmpdir(), 'orca-worker-dsh-cont-'))
      tempDirs.push(userData)
      setAppEnvironment({
        getPath: () => userData,
        getAppPath: () => userData,
        getVersion: () => '0.0.0',
        isPackaged: () => true,
        getCliLauncherPath: () => join(userData, 'orca'),
        onWillQuit: () => {},
        exit: () => {},
        getAppMetrics: () => []
      })
      const createTerminal = vi.fn()
      const runtime = {
        bots: { list: () => h.bots },
        memoryProviders: h.service,
        createTerminal
      }
      const handle = 'term-dsh-continue'
      const first = await h.service.bindWorkerMemory({
        sessionId: 'terminal-worker:dispatch-a:dsh',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'dsh',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        launchDirectory: h.sharedDir
      })
      const tools = await h.service.resolveWorkerMemoryTools({
        binding: first,
        provider: 'dsh',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      h.setIncarnation(handle)
      h.service.activateWorkerTerminalMemoryChannel(handle)
      const env: Record<string, string> = { PATH: '/usr/bin:/bin' }
      const launch = await withTerminalMcpServers(
        {
          launchAgent: 'dsh',
          command: 'dsh-tui .',
          env,
          envToDelete: [],
          shell: 'posix',
          cwd: h.sharedDir,
          worktreeId: h.sharedDir,
          connectionId: undefined,
          isFreshLaunch: true,
          codexHome: null,
          workerMemoryTools: tools
        },
        { relay: h.relay }
      )
      const token = env[ORCA_MEMORY_MCP_TOKEN_ENV]!
      expect(launch.command).toContain('--patch')
      const parsed = tokenizeStartupCommand(launch.command!, 'posix')
      expect(parsed.ok).toBe(true)
      const patchIndex = parsed.ok ? parsed.tokens.indexOf('--patch') : -1
      const patchText = await readFile(parsed.ok ? parsed.tokens[patchIndex + 1]! : '', 'utf8')
      const dshUrl = /url: "([^"]+)"/.exec(patchText)?.[1]
      expect(dshUrl).toContain('/memory-mcp/fake-mem/mcp')
      expect(patchText).not.toContain(token)
      const dshCall = async (body: Record<string, unknown>) => {
        const res = await fetch(dshUrl!, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify(toRpcBody(body))
        })
        const parsedBody: unknown = await res.json()
        return {
          status: res.status,
          json: unwrapRpc(isRecord(parsedBody) ? parsedBody : {})
        }
      }
      expect((await dshCall({ tool: 'write', content: 'DSH-FIRST-MARKER' })).status).toBe(200)
      await h.service.releaseWorkerMemoryDispatch('dispatch-a', 'worker_released')
      expect((await dshCall({ tool: 'recall', query: 'DSH-FIRST-MARKER' })).status).toBe(403)
      const warning = await adoptTerminalWorkerMemory({
        runtime,
        dispatchId: 'dispatch-a2',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        agent: 'dsh'
      })
      expect(warning).toBeUndefined()
      expect(createTerminal).not.toHaveBeenCalled()
      expect((await dshCall({ tool: 'recall', query: 'DSH-FIRST-MARKER' })).json.items).toEqual([
        expect.objectContaining({ content: 'DSH-FIRST-MARKER' })
      ])
      expect((await dshCall({ tool: 'write', content: 'DSH-SECOND-MARKER' })).status).toBe(200)
      const active = h.service.workerBindings
        .listActive()
        .find((entry) => entry.terminalHandle === handle)
      expect(active).toMatchObject({ dispatchId: 'dispatch-a2', botId: 'bot-a' })
      await h.service.revokeWorkerMemoryBot('bot-a', 'bot_revoked')
      expect((await dshCall({ tool: 'recall', query: 'DSH-SECOND-MARKER' })).status).toBe(401)
    } finally {
      vi.useRealTimers()
      await h.cleanup()
    }
  })

  it('revokes a terminal channel when the same Bot continues in a different project', async () => {
    const h = await setupHarness()
    try {
      const handle = 'term-project-identity'
      const sessionId = 'terminal-worker:dispatch-a:project'
      const binding = await h.service.bindWorkerMemory({
        sessionId,
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        launchDirectory: h.sharedDir
      })
      const tools = await h.service.resolveWorkerMemoryTools({
        binding,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      h.setIncarnation(handle)
      h.service.activateWorkerTerminalMemoryChannel(handle)
      expect((await mcpCall(tools, { tool: 'recall', query: 'ok' })).status).toBe(200)
      const channel = h.service.getActiveWorkerTerminalMemoryChannel(handle)!
      expect(channel.projectKey).toBeTruthy()

      const otherDir = join(h.dir, 'other-project-work')
      await mkdir(otherDir, { recursive: true })
      const activeBinding = h.service.getWorkerMemoryBinding(sessionId)!
      activeBinding.launchDirectory = otherDir
      const callsBefore = h.upstream.calls.length
      expect((await mcpCall(tools, { tool: 'recall', query: 'ok' })).status).toBe(401)
      expect(h.upstream.calls.length).toBe(callsBefore)
      expect(h.service.getActiveWorkerTerminalMemoryChannel(handle)).toBeUndefined()
      expect(h.service.workerTerminalChannels.get(channel.id)?.revokedReason).toBe(
        'project_changed'
      )
    } finally {
      await h.cleanup()
    }
  })

  it('rejects knowledge-base identity overrides in memory tool arguments before reaching upstream', async () => {
    const h = await setupHarness()
    try {
      const handle = 'term-kb-override'
      const binding = await h.service.bindWorkerMemory({
        sessionId: 'terminal-worker:dispatch-a:kb',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        launchDirectory: h.sharedDir
      })
      const tools = await h.service.resolveWorkerMemoryTools({
        binding,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      h.setIncarnation(handle)
      h.service.activateWorkerTerminalMemoryChannel(handle)
      const callsBefore = h.upstream.calls.length
      for (const args of [
        { kbId: 'kb-other' },
        { kb: 'kb-other' },
        { knowledgeBaseId: 'kb-other' },
        { bankName: 'kb-other' }
      ]) {
        expect((await mcpCall(tools, { tool: 'recall', query: 'ok', ...args })).status).toBe(403)
      }
      expect(h.upstream.calls.length).toBe(callsBefore)
      expect((await mcpCall(tools, { tool: 'recall', query: 'ok' })).status).toBe(200)
    } finally {
      await h.cleanup()
    }
  })

  it('aborts an in-flight old-dispatch memory call when the same Bot is redispatched on its terminal', async () => {
    const h = await setupHarness({ slowWritePrefix: 'SLOW-INFLIGHT-' })
    try {
      const handle = 'term-inflight-redispatch'
      const sessionId = 'terminal-worker:dispatch-a:inflight'
      const binding = await h.service.bindWorkerMemory({
        sessionId,
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        launchDirectory: h.sharedDir
      })
      const tools = await h.service.resolveWorkerMemoryTools({
        binding,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      h.setIncarnation(handle)
      h.service.activateWorkerTerminalMemoryChannel(handle)

      const marker = 'SLOW-INFLIGHT-REDISPATCH-MARKER'
      const pending = mcpCall(tools, { tool: 'write', content: marker })
      await h.upstream.waitForCall(marker)
      const redispatchRuntime = {
        bots: { list: () => h.bots },
        memoryProviders: h.service,
        createTerminal: vi.fn()
      }
      const warning = await adoptTerminalWorkerMemory({
        runtime: redispatchRuntime,
        dispatchId: 'dispatch-a2',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        agent: 'codex'
      })
      expect(warning).toBeUndefined()
      expect((await pending).status).toBe(404)
      const entries = h.upstream.banks.get('bank-bot-a') ?? []
      expect(entries.some((entry) => entry.content === marker)).toBe(false)
      expect((await mcpCall(tools, { tool: 'recall', query: marker })).json.items).toEqual([])
      expect((await mcpCall(tools, { tool: 'write', content: 'AFTER-REDISPATCH' })).status).toBe(
        200
      )
      const active = h.service.workerBindings
        .listActive()
        .find((entry) => entry.terminalHandle === handle)
      expect(active).toMatchObject({ dispatchId: 'dispatch-a2', botId: 'bot-a' })
      expect(h.upstream.calls.at(-1)).toMatchObject({
        sessionId: active!.sessionId,
        role: 'worker-dispatch'
      })
    } finally {
      await h.cleanup()
    }
  })

  it('aborts an in-flight memory call when the Bot is revoked mid-request', async () => {
    const h = await setupHarness({ slowWritePrefix: 'SLOW-INFLIGHT-' })
    try {
      const handle = 'term-inflight-revoke'
      const binding = await h.service.bindWorkerMemory({
        sessionId: 'terminal-worker:dispatch-a:revoke-inflight',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        launchDirectory: h.sharedDir
      })
      const tools = await h.service.resolveWorkerMemoryTools({
        binding,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      h.setIncarnation(handle)
      h.service.activateWorkerTerminalMemoryChannel(handle)

      const marker = 'SLOW-INFLIGHT-REVOKE-MARKER'
      const pending = mcpCall(tools, { tool: 'write', content: marker })
      await h.upstream.waitForCall(marker)
      await h.service.revokeWorkerMemoryBot('bot-a', 'bot_revoked')
      expect((await pending).status).toBe(404)
      const entries = h.upstream.banks.get('bank-bot-a') ?? []
      expect(entries.some((entry) => entry.content === marker)).toBe(false)
      expect((await mcpCall(tools, { tool: 'recall', query: marker })).status).toBe(401)
    } finally {
      await h.cleanup()
    }
  })
})

import { registerS08TerminalCases } from './worker-memory-s08-terminal.test-cases'

registerS08TerminalCases()
