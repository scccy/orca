import { expect, it } from 'vitest'
import { LOCAL_CLI_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { createT02RpcFixture, rpcResult } from './worker-memory-s08-rpc-fixture'
import { rawMcp, urlServer } from './worker-memory-s08-mcp-contract.test-fixture'
import {
  EXPERIENCE_TOOL_OPERATIONS,
  EXPERIENCE_TOOLS,
  bindGrantWorker,
  captureMcpConfigs,
  linkGrantProject,
  seedGrantDispatches,
  type GrantHarnessFactory
} from './worker-memory-s08-t02-grant-fixture'
import { isRecord, mcpCall } from './worker-memory-test-support'

type DispatchResult = {
  ok: boolean
  ctx?: Record<string, unknown>
  tools?: SessionMcpTools
}

type ListedTool = { name: string; description: string; inputSchema: unknown }

function isListedTool(value: unknown): value is ListedTool {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.description === 'string' &&
    'inputSchema' in value
  )
}

function listedToolsFrom(value: unknown): ListedTool[] {
  if (!isRecord(value) || !isRecord(value.result) || !Array.isArray(value.result.tools)) {
    throw new Error('tools/list response missing tools')
  }
  const tools = value.result.tools
  if (!tools.every(isListedTool)) {
    throw new Error('tools/list response has malformed tool entries')
  }
  return tools
}

const BUSINESS_CALLS = [
  { tool: 'experience.list', args: { query: 'all' } },
  { tool: 'experience.decide', args: { documentId: 'doc-1', decision: 'accept' } },
  { tool: 'experience.promote', args: { documentId: 'doc-1' } },
  { tool: 'experience.getMode', args: {} },
  { tool: 'experience.setMode', args: { mode: 'auto' } }
]

export function registerS08ExperienceMcpCases(harness: GrantHarnessFactory): void {
  it('S08/T02-AC03 exposes host-declared experience tools through standard MCP tools/list and tools/call on the generic dispatch entry without host vendor logic or client identity fields', async () => {
    const value = await harness({
      toolOperations: EXPERIENCE_TOOL_OPERATIONS,
      extraTools: EXPERIENCE_TOOLS
    })
    const configs = captureMcpConfigs(value)
    const { projectKey } = await linkGrantProject(value)
    seedGrantDispatches(value)
    const d1Tools = await bindGrantWorker(value, 'grant-d1-worker', 'grant-d1')
    expect(
      (await mcpCall(d1Tools, { tool: 'write', content: 'EXPERIENCE-D1-MARKER' })).status
    ).toBe(200)
    const workerConfig = configs.find((config) => config.headers?.['x-fake-bank'] === 'kb-bot-a')
    expect(workerConfig).toMatchObject({
      transport: 'http',
      url: value.upstream.url,
      toolOperations: EXPERIENCE_TOOL_OPERATIONS
    })
    expect(Object.keys(workerConfig!.headers ?? {}).sort()).toEqual([
      'authorization',
      'x-fake-bank',
      'x-fake-key'
    ])
    value.db.exec(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = 'grant-d1'`)
    await value.service.releaseWorkerMemoryDispatch('grant-d1', 'released')

    const { dispatchTools } = createT02RpcFixture(value)
    const main = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(main).toMatchObject({
      ok: true,
      botId: 'bot-a',
      dispatchId: 'grant-d1',
      runId: 'run-grant',
      worktreeId: 'W1',
      ctx: {
        botId: 'bot-a',
        projectKey,
        worktreeId: 'W1',
        runId: 'run-grant',
        dispatchId: 'grant-d1',
        sessionId: 'chat-bot-a',
        caller: { kind: 'bot', id: 'bot-a' },
        permissions: {
          botPrivate: 'rw',
          botProject: 'rw',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    })
    const server = urlServer(main.tools!, 'memory-fake-mem')
    expect(server.url).toContain('/memory-mcp/fake-mem/mcp')
    expect(JSON.stringify(main.tools)).not.toContain('bot-key-bot-a-secret')
    expect(JSON.stringify(main.tools)).not.toContain(value.upstream.url)

    const listed = await rawMcp(main.tools!, { jsonrpc: '2.0', id: 21, method: 'tools/list' })
    expect(listed.status).toBe(200)
    const listedTools = listedToolsFrom(listed.json)
    expect(listedTools.map((entry) => entry.name)).toEqual(['recall', 'write', ...EXPERIENCE_TOOLS])
    expect(listedTools.find((entry) => entry.name === 'experience.decide')).toEqual({
      name: 'experience.decide',
      description: 'Extra experience.decide tool',
      inputSchema: { type: 'object' }
    })
    const listedCall = value.upstream.calls.at(-1)!
    expect(listedCall.headers).toMatchObject({
      'x-orca-memory-provider': 'fake-mem',
      'x-orca-memory-bot-id': 'bot-a',
      'x-orca-memory-session-id': 'chat-bot-a',
      'x-orca-memory-session-role': 'bot-chat',
      'x-orca-memory-dispatch-id': 'grant-d1',
      'x-orca-memory-run-id': 'run-grant',
      'x-orca-memory-worktree-id': 'W1',
      'x-orca-memory-caller-kind': 'bot',
      'x-orca-memory-caller-id': 'bot-a'
    })
    expect(listedCall.authorization).toBe('Bearer bot-key-bot-a-secret')
    expect(listedCall.scope).toMatchObject({
      botId: 'bot-a',
      botName: 'Bot Alpha',
      actorId: 'owner',
      projectKey,
      worktreeId: 'W1',
      runId: 'run-grant',
      dispatchId: 'grant-d1',
      sessionId: 'chat-bot-a',
      sessionRole: 'bot-chat',
      caller: { kind: 'bot', id: 'bot-a' },
      permissions: {
        botPrivate: 'rw',
        botProject: 'rw',
        projectShared: 'ro',
        sessionScratch: 'none'
      }
    })

    for (const { tool, args } of BUSINESS_CALLS) {
      const before = value.upstream.calls.length
      const response = await mcpCall(main.tools!, { tool, ...args })
      expect(response.status).toBe(200)
      expect(response.json).toMatchObject({
        ok: true,
        accepted: true,
        tool,
        ...(Object.keys(args).length > 0 ? { received: args } : {})
      })
      expect(value.upstream.calls.length).toBe(before + 1)
      const call = value.upstream.calls.at(-1)!
      expect(call.bank).toBe('kb-bot-a')
      expect(call.key).toBe('bot-key-bot-a-secret')
      expect(call.body).toMatchObject({
        method: 'tools/call',
        params: { name: tool, arguments: args }
      })
      expect(call.scope).toMatchObject({
        botId: 'bot-a',
        projectKey,
        worktreeId: 'W1',
        runId: 'run-grant',
        dispatchId: 'grant-d1',
        caller: { kind: 'bot', id: 'bot-a' },
        permissions: {
          botPrivate: 'rw',
          botProject: 'rw',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      })
    }

    const beforeIdentity = value.upstream.calls.length
    const identityAttempt = await mcpCall(main.tools!, {
      tool: 'experience.decide',
      documentId: 'doc-1',
      decision: 'accept',
      botId: 'bot-b'
    })
    expect(identityAttempt.status).toBe(403)
    expect(String(identityAttempt.json.error ?? identityAttempt.json.message ?? '')).toContain(
      'cannot override bot, bank, project, knowledge base, or session identity'
    )
    expect(value.upstream.calls.length).toBe(beforeIdentity)

    const beforeManagement = value.upstream.calls.length
    const managementAttempt = await mcpCall(main.tools!, { tool: 'experience.bind' })
    expect(managementAttempt.status).toBe(403)
    expect(value.upstream.calls.length).toBe(beforeManagement)
  })
}
