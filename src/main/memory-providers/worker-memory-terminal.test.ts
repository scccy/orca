import { mkdtemp, readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { tokenizeStartupCommand } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { codexTerminalMcpArgs } from '../mcp-servers/terminal/codex-terminal-mcp-args'
import { terminalMcpAdapterFor } from '../mcp-servers/terminal/terminal-mcp-adapters'
import { withTerminalMcpServers } from '../mcp-servers/terminal/terminal-mcp-launch'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { RuntimeTerminalCreate } from '../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { TerminalCreateOptions } from '../runtime/terminal/launch/terminal-create-options'
import {
  ORCA_MEMORY_MCP_TOKEN_ENV,
  resolveCoordinatorSessionMemoryTools
} from './memory-session-mcp-tools'
import {
  adoptTerminalWorkerMemory,
  createExistingWorktreeWorkerTerminal
} from '../runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import { setupHarness } from './worker-memory-test-harness'
import {
  cleanupWorkerMemoryTestResources,
  mcpCall,
  parseCodexTerminalArgs,
  tempDirs,
  toRpcBody,
  unwrapRpc,
  isRecord
} from './worker-memory-test-support'

afterEach(cleanupWorkerMemoryTestResources)

describe('ORCA-34 terminal worker memory', () => {
  it('binds Orca-dispatched terminal workers by trusted dispatch, supports fresh Codex MCP config, reports adopted/DSH gaps, and keeps other bots isolated', async () => {
    const h = await setupHarness()
    try {
      h.upstream.banks.set('bank-bot-a', [
        { content: 'terminal-alpha-baseline', source: 'https://memory.example/bank-bot-a/terminal' }
      ])
      h.upstream.banks.set('bank-bot-b', [
        { content: 'terminal-beta-baseline', source: 'https://memory.example/bank-bot-b/terminal' }
      ])
      const createTerminal = vi.fn(
        async (
          _selector: string,
          _options: TerminalCreateOptions
        ): Promise<RuntimeTerminalCreate> => ({
          handle: 'term-fresh-handle',
          tabId: 'tab',
          paneKey: 'pane',
          ptyId: 'pty',
          worktreeId: h.sharedDir,
          title: 'worker-task',
          surface: 'background'
        })
      )
      const runtime = {
        bots: { list: () => h.bots },
        memoryProviders: h.service,
        createTerminal
      }

      const terminalA = await createExistingWorktreeWorkerTerminal({
        runtime,
        worktreeId: h.sharedDir,
        agent: 'codex',
        taskId: 'task-a',
        dispatchId: 'dispatch-a',
        effects: [],
        person: 'owner'
      })
      expect(terminalA.handle).toBe('term-fresh-handle')
      const optionsA = createTerminal.mock.calls[0]![1]
      expect(optionsA.workerMemoryBinding).toMatchObject({
        dispatchId: 'dispatch-a',
        botId: 'bot-a'
      })
      expect(optionsA.workerMemoryBinding?.sessionId).toMatch(/^terminal-worker:dispatch-a:/)

      createTerminal.mockClear()
      await createExistingWorktreeWorkerTerminal({
        runtime,
        worktreeId: h.sharedDir,
        agent: 'codex',
        taskId: 'task-b',
        dispatchId: 'dispatch-b',
        effects: [],
        person: 'owner'
      })
      const optionsB = createTerminal.mock.calls[0]![1]
      expect(optionsB.workerMemoryBinding).toMatchObject({
        dispatchId: 'dispatch-b',
        botId: 'bot-b'
      })

      createTerminal.mockClear()
      await createExistingWorktreeWorkerTerminal({
        runtime,
        worktreeId: h.sharedDir,
        agent: 'codex',
        taskId: 'task-no-dispatch',
        effects: [],
        person: 'owner'
      })
      const optionsNoDispatch = createTerminal.mock.calls[0]![1]
      expect(optionsNoDispatch.workerMemoryBinding).toBeUndefined()

      // Simulate the fresh Codex terminal launch receiving worker memory MCP via env-ref args.
      const bindingA = await h.service.bindWorkerMemory({
        sessionId: optionsA.workerMemoryBinding!.sessionId,
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: 'term-fresh-handle',
        launchDirectory: h.sharedDir
      })
      h.setIncarnation('term-fresh-handle')
      const toolsA = await h.service.resolveWorkerMemoryTools({
        binding: bindingA,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      const args = codexTerminalMcpArgs(toolsA.servers, 'posix')
      expect(args.skipped).toEqual([])
      expect(args.args.join(' ')).not.toContain(toolsA.env[ORCA_MEMORY_MCP_TOKEN_ENV]!)
      const parsed = parseCodexTerminalArgs(args.args)
      expect(parsed.url).toContain('/memory-mcp/fake-mem/mcp')
      expect(parsed.envVar).toBe(ORCA_MEMORY_MCP_TOKEN_ENV)
      const token = toolsA.env[parsed.envVar]!
      const callWithParsed = async (
        body: Record<string, unknown>,
        extra: Record<string, string> = {}
      ) => {
        const res = await fetch(parsed.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
            ...extra
          },
          body: JSON.stringify(toRpcBody(body))
        })
        const parsedBody: unknown = await res.json()
        return { status: res.status, json: unwrapRpc(isRecord(parsedBody) ? parsedBody : {}) }
      }
      const marker = `TERMINAL-CODEX-UNIQUE-${randomUUID()}`
      expect(
        (await callWithParsed({ tool: 'recall', query: 'terminal-alpha-baseline' })).json.items
      ).toEqual([expect.objectContaining({ content: 'terminal-alpha-baseline' })])
      expect((await callWithParsed({ tool: 'write', content: marker })).status).toBe(200)
      expect((await callWithParsed({ tool: 'recall', query: marker })).json.items).toEqual([
        expect.objectContaining({ content: marker })
      ])

      // Fresh authorized Codex session in bot A's chat sees the terminal discovery by topic only.
      const freshA = await resolveCoordinatorSessionMemoryTools(
        { registry: h.service.registry, scopeResolver: h.service.scopeResolver, relay: h.relay },
        {
          sessionId: 'fresh-codex-session-terminal-check',
          provider: 'codex',
          location: { workspaceId: folderWorkspaceKey('ws-alpha') }
        },
        h.botHome(h.bots[0]!),
        SessionMcpTools.none
      )
      expect((await mcpCall(freshA, { tool: 'recall', query: marker })).json.items).toEqual([
        expect.objectContaining({
          content: marker,
          source: expect.stringContaining('memory.example/bank-bot-a')
        })
      ])

      // DSH fresh terminals get a session-scoped --patch config with an env-ref bearer token.
      expect(terminalMcpAdapterFor('dsh')).not.toBeNull()
      const userData = await mkdtemp(join(tmpdir(), 'orca-worker-dsh-'))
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
      const dshTerminalBinding = await h.service.bindWorkerMemory({
        sessionId: 'terminal-dsh-worker',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'dsh',
        worktreeId: h.sharedDir,
        terminalHandle: 'term-dsh',
        launchDirectory: h.sharedDir
      })
      h.setIncarnation('term-dsh')
      const dshTerminalTools = await h.service.resolveWorkerMemoryTools({
        binding: dshTerminalBinding,
        provider: 'dsh',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      const dshInput = {
        launchAgent: 'dsh' as const,
        command: 'dsh-tui .',
        env: { PATH: '/usr/bin:/bin' } satisfies Record<string, string>,
        envToDelete: [] satisfies string[],
        shell: 'posix' as const,
        cwd: h.sharedDir,
        worktreeId: h.sharedDir,
        connectionId: undefined,
        isFreshLaunch: true,
        codexHome: null,
        workerMemoryTools: dshTerminalTools
      }
      const dshLaunch = await withTerminalMcpServers(dshInput, { relay: h.relay })
      expect(dshLaunch.command).toContain('--patch')
      expect(dshLaunch.command).not.toContain(dshTerminalTools.env[ORCA_MEMORY_MCP_TOKEN_ENV]!)
      expect(dshLaunch.pane?.launchFile).toMatch(/^dsh-[0-9a-f]+\.yml$/)
      const dshParsed = tokenizeStartupCommand(dshLaunch.command!, 'posix')
      expect(dshParsed.ok).toBe(true)
      const patchIndex = dshParsed.ok ? dshParsed.tokens.indexOf('--patch') : -1
      expect(patchIndex).toBe(1)
      const patchPath = dshParsed.ok ? dshParsed.tokens[patchIndex + 1]! : ''
      const patchText = await readFile(patchPath, 'utf8')
      expect(patchText).toContain("name: '@deepseek-ai/dsh-mcp-client'")
      expect(patchText).toContain('transport: streamable-http')
      expect(patchText).toContain('/memory-mcp/fake-mem/mcp')
      expect(patchText).toContain(
        `"authorization": !!js '\`Bearer \${process.env.${ORCA_MEMORY_MCP_TOKEN_ENV}}\`'`
      )
      expect(patchText).not.toContain(dshTerminalTools.env[ORCA_MEMORY_MCP_TOKEN_ENV]!)
      expect(dshInput.env[ORCA_MEMORY_MCP_TOKEN_ENV]).toBe(
        dshTerminalTools.env[ORCA_MEMORY_MCP_TOKEN_ENV]
      )
      const dshUrl = /url: "([^"]+)"/.exec(patchText)?.[1]
      expect(dshUrl).toContain('/memory-mcp/fake-mem/mcp')
      const dshToken = dshInput.env[ORCA_MEMORY_MCP_TOKEN_ENV]!
      const dshCall = async (body: Record<string, unknown>) => {
        const res = await fetch(dshUrl!, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${dshToken}` },
          body: JSON.stringify(toRpcBody(body))
        })
        return {
          status: res.status,
          json: await res.json().then((body: unknown) => unwrapRpc(isRecord(body) ? body : {}))
        }
      }
      const dshTopic = `TERMINAL-DSH-TOPIC-${randomUUID()}`
      const dshMarker = `TERMINAL-DSH-UNIQUE-${randomUUID()}`
      const beforeDsh = await resolveCoordinatorSessionMemoryTools(
        { registry: h.service.registry, scopeResolver: h.service.scopeResolver, relay: h.relay },
        {
          sessionId: `fresh-codex-before-dsh-terminal-${randomUUID()}`,
          provider: 'codex',
          location: { workspaceId: folderWorkspaceKey('ws-alpha') }
        },
        h.botHome(h.bots[0]!),
        SessionMcpTools.none
      )
      expect((await mcpCall(beforeDsh, { tool: 'recall', query: dshTopic })).json.items).toEqual([])
      expect((await dshCall({ tool: 'recall', query: dshTopic })).json.items).toEqual([])
      expect((await dshCall({ tool: 'write', content: `${dshTopic} ${dshMarker}` })).status).toBe(
        200
      )
      await h.service.releaseWorkerMemorySession('terminal-dsh-worker', {
        reason: 'worker_released'
      })
      expect((await dshCall({ tool: 'recall', query: dshTopic })).status).toBe(403)
      const freshDsh = await resolveCoordinatorSessionMemoryTools(
        { registry: h.service.registry, scopeResolver: h.service.scopeResolver, relay: h.relay },
        {
          sessionId: `fresh-codex-after-dsh-terminal-${randomUUID()}`,
          provider: 'codex',
          location: { workspaceId: folderWorkspaceKey('ws-alpha') }
        },
        h.botHome(h.bots[0]!),
        SessionMcpTools.none
      )
      expect((await mcpCall(freshDsh, { tool: 'recall', query: dshTopic })).json.items).toEqual([
        expect.objectContaining({
          content: `${dshTopic} ${dshMarker}`,
          source: expect.stringContaining('memory.example/bank-bot-a')
        })
      ])
      const otherBot = await resolveCoordinatorSessionMemoryTools(
        { registry: h.service.registry, scopeResolver: h.service.scopeResolver, relay: h.relay },
        {
          sessionId: `fresh-codex-other-bot-${randomUUID()}`,
          provider: 'codex',
          location: { workspaceId: folderWorkspaceKey('ws-beta') }
        },
        h.botHome(h.bots[1]!),
        SessionMcpTools.none
      )
      expect((await mcpCall(otherBot, { tool: 'recall', query: dshTopic })).json.items).toEqual([])
      h.service.revokeWorkerTerminalMemoryChannelByHandle('term-dsh', 'terminal_closed')
      expect((await dshCall({ tool: 'recall', query: dshTopic })).status).toBe(401)
      // `dsh tui .` takes the patch after its subcommand.
      const dshTuiInput = { ...dshInput, env: { PATH: '/usr/bin:/bin' }, command: 'dsh tui .' }
      const dshTuiLaunch = await withTerminalMcpServers(dshTuiInput, { relay: h.relay })
      const dshTuiParsed = tokenizeStartupCommand(dshTuiLaunch.command!, 'posix')
      expect(dshTuiParsed.ok && dshTuiParsed.tokens.slice(0, 3)).toEqual(['dsh', 'tui', '--patch'])
      // DSH structured ACP path still resolves usable tools.
      const dshBinding = await h.service.bindWorkerMemory({
        sessionId: 'structured-dsh-gap-check',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'structured',
        agent: 'dsh',
        worktreeId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      const dshTools = await h.service.resolveWorkerMemoryTools({
        binding: dshBinding,
        provider: 'dsh',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      expect(dshTools.servers).toHaveLength(1)

      // Adopting an existing terminal process cannot hot-inject; old identity is invalid and binding records the gap.
      const adoptOld = await h.service.bindWorkerMemory({
        sessionId: 'adopt-old-terminal',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: 'term-adopted-handle',
        launchDirectory: h.sharedDir
      })
      h.setIncarnation('term-adopted-handle')
      const oldTools = await h.service.resolveWorkerMemoryTools({
        binding: adoptOld,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      createTerminal.mockClear()
      const warning = await adoptTerminalWorkerMemory({
        runtime,
        dispatchId: 'dispatch-b',
        worktreeId: h.sharedDir,
        terminalHandle: 'term-adopted-handle',
        agent: 'codex'
      })
      expect(warning).toContain('adopted_process_cross_bot_memory_revoked')
      expect(createTerminal).not.toHaveBeenCalled()
      expect((await mcpCall(oldTools, { tool: 'recall', query: marker })).status).toBe(401)
      const adopted = h.service.workerBindings
        .listActive()
        .find((entry) => entry.terminalHandle === 'term-adopted-handle')
      expect(adopted).toMatchObject({
        dispatchId: 'dispatch-b',
        botId: 'bot-b',
        toolsUnavailableReason: 'adopted_process_cross_bot_memory_revoked'
      })

      // After the rejection, a legal fresh terminal for bot B still reads its own isolated memory.
      createTerminal.mockResolvedValue({
        handle: 'term-b-fresh',
        tabId: 'tab',
        paneKey: 'pane',
        ptyId: 'pty',
        worktreeId: h.sharedDir,
        title: 'worker-task-b2',
        surface: 'background'
      } satisfies RuntimeTerminalCreate)
      await createExistingWorktreeWorkerTerminal({
        runtime,
        worktreeId: h.sharedDir,
        agent: 'codex',
        taskId: 'task-b2',
        dispatchId: 'dispatch-b',
        effects: [],
        person: 'owner'
      })
      const optionsB2 = createTerminal.mock.calls[0]![1]
      expect(optionsB2.workerMemoryBinding).toMatchObject({
        dispatchId: 'dispatch-b',
        botId: 'bot-b'
      })
      const bindingB2 = await h.service.bindWorkerMemory({
        sessionId: optionsB2.workerMemoryBinding!.sessionId,
        dispatchId: 'dispatch-b',
        botId: 'bot-b',
        kind: 'terminal',
        agent: 'codex',
        worktreeId: h.sharedDir,
        terminalHandle: 'term-b-fresh',
        launchDirectory: h.sharedDir
      })
      h.setIncarnation('term-b-fresh')
      const toolsB2 = await h.service.resolveWorkerMemoryTools({
        binding: bindingB2,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      expect(
        (await mcpCall(toolsB2, { tool: 'recall', query: 'terminal-beta-baseline' })).json.items
      ).toEqual([expect.objectContaining({ content: 'terminal-beta-baseline' })])
      expect((await mcpCall(toolsB2, { tool: 'recall', query: marker })).json.items).toEqual([])
      const bMarker = `TERMINAL-B-UNIQUE-${randomUUID()}`
      expect((await mcpCall(toolsB2, { tool: 'write', content: bMarker })).status).toBe(200)
      expect((await mcpCall(toolsA, { tool: 'recall', query: bMarker })).json.items).toEqual([])
    } finally {
      await h.cleanup()
    }
  })
})
