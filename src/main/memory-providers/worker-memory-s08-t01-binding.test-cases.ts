import { expect, it } from 'vitest'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { LOCAL_CLI_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import { createT02RpcFixture, rpcResult } from './worker-memory-s08-rpc-fixture'
import type { S08Harness } from './worker-memory-s08-fixtures'
import { createFakeMemoryProvider, type FakeMemoryState } from './worker-memory-test-fake-provider'
import { mcpCall } from './worker-memory-test-support'
import { startUpstream } from './worker-memory-test-upstream'

type DispatchResult = {
  ok: boolean
  reason?: string
  botId?: string
  dispatchId?: string
  runId?: string
  worktreeId?: string
  ctx?: Record<string, unknown>
  tools?: SessionMcpTools
}

function emptyState(kbLinks: Set<string>): FakeMemoryState {
  return {
    beforeTurn: [],
    afterTurn: [],
    starts: [],
    ends: [],
    ctxs: [],
    directRecall: 0,
    directWrite: 0,
    failBeforeTurn: false,
    failAfterTurn: false,
    kbLinks
  }
}

export function registerS08T01BindingCases(
  harness: (options?: { defaultActorId?: string }) => Promise<S08Harness>
): void {
  it('S08/T01-AC03 keeps the original Bot, project, run, worktree, Provider and Bank binding after redispatch, provider switch and mapping change, rejecting unbound dispatches without current-state fallback', async () => {
    const value = await harness({ defaultActorId: 'user-owner' })
    value.db.exec(`
        INSERT INTO runs VALUES ('run-t01-rel', 'chat-bot-a');
        INSERT INTO dispatch_contexts VALUES
          ('t01-d1', 'run-t01-rel', 'chat-bot-a', 't01-d1-worker', 50, 'dispatched'),
          ('t01-d2', 'run-t01-rel', 'chat-bot-a', 't01-d2-worker', 51, 'dispatched');
        INSERT INTO worker_dispatches VALUES ('t01-d1', 'W1', 50), ('t01-d2', 'W1', 51);
      `)
    const projectKey = (
      await value.service.scopeResolver.resolveProjectKeyForDirectory(value.sharedDir)
    ).projectKey
    value.state.kbLinks = new Set()
    await value.provider.sharedKnowledge!.linkBotToProjectKB({
      botId: 'bot-a',
      projectKey,
      kbId: `kb-${projectKey}`,
      permission: 'rw'
    })
    const botA = value.bots[0]!
    botA.externalMemory!.linkedProjectKeys = [projectKey]
    const d1Binding = await value.service.bindWorkerMemory({
      sessionId: 't01-d1-worker',
      dispatchId: 't01-d1',
      botId: 'bot-a',
      kind: 'structured',
      agent: 'codex',
      worktreeId: 'W1',
      launchDirectory: value.sharedDir
    })
    const d1Tools = await value.service.resolveWorkerMemoryTools({
      binding: d1Binding,
      provider: 'codex',
      workspaceId: 'W1',
      launchDirectory: value.sharedDir
    })
    expect((await mcpCall(d1Tools, { tool: 'write', content: 'T01-AC03-D1-MARKER' })).status).toBe(
      200
    )
    const d1Call = value.upstream.calls.at(-1)!
    expect(d1Call.scope).toMatchObject({
      botId: 'bot-a',
      projectKey,
      worktreeId: 'W1',
      runId: 'run-t01-rel',
      dispatchId: 't01-d1',
      caller: { kind: 'worker', id: 't01-d1-worker' },
      permissions: {
        botPrivate: 'rw',
        botProject: 'rw',
        projectShared: 'ro',
        sessionScratch: 'rw'
      }
    })
    expect(d1Call.bank).toBe('kb-bot-a')
    value.db.exec(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = 't01-d1'`)
    await value.service.releaseWorkerMemoryDispatch('t01-d1', 'released')
    const d2Binding = await value.service.bindWorkerMemory({
      sessionId: 't01-d2-worker',
      dispatchId: 't01-d2',
      botId: 'bot-a',
      kind: 'structured',
      agent: 'codex',
      worktreeId: 'W1',
      launchDirectory: value.sharedDir
    })
    const d2Tools = await value.service.resolveWorkerMemoryTools({
      binding: d2Binding,
      provider: 'codex',
      workspaceId: 'W1',
      launchDirectory: value.sharedDir
    })
    expect((await mcpCall(d2Tools, { tool: 'write', content: 'T01-AC03-D2-MARKER' })).status).toBe(
      200
    )

    const altUpstream = await startUpstream({ providerId: 'fake-mem-alt' })
    const altState = emptyState(new Set([`bot-a:${projectKey}`]))
    value.service.registry.registerProvider(
      createFakeMemoryProvider({
        state: altState,
        upstreamUrl: altUpstream.url,
        providerId: 'fake-mem-alt'
      })
    )
    await value.service.configStore.updateAdminConfig('fake-mem-alt', {
      endpoint: 'https://fake-memory-alt.test'
    })
    await value.service.credentialStore.setAdminSecrets('fake-mem-alt', { root_key: 'root-secret' })
    await value.service.credentialStore.setBotSecrets('bot-a', 'fake-mem-alt', {
      bot_key: 'bot-key-bot-a-secret'
    })
    botA.externalMemory!.providerId = 'fake-mem-alt'
    botA.externalMemory!.botConfig = { bank_id: 'bank-bot-a' }
    botA.externalMemory!.linkedProjectKeys = []
    value.db.exec(`
        INSERT INTO runs VALUES ('run-t01-rel2', 'chat-bot-a');
        INSERT INTO dispatch_contexts VALUES
          ('t01-d3', 'run-t01-rel2', 'chat-bot-a', 't01-d3-worker', 52, 'dispatched');
        INSERT INTO worker_dispatches VALUES ('t01-d3', 'W1', 52);
      `)
    const d3Binding = await value.service.bindWorkerMemory({
      sessionId: 't01-d3-worker',
      dispatchId: 't01-d3',
      botId: 'bot-a',
      kind: 'structured',
      agent: 'codex',
      worktreeId: 'W1',
      launchDirectory: value.sharedDir
    })
    const d3Tools = await value.service.resolveWorkerMemoryTools({
      binding: d3Binding,
      provider: 'codex',
      workspaceId: 'W1',
      launchDirectory: value.sharedDir
    })
    expect((await mcpCall(d3Tools, { tool: 'write', content: 'T01-AC03-D3-MARKER' })).status).toBe(
      200
    )
    const d3WorkerCall = altUpstream.calls.at(-1)!
    expect(d3WorkerCall.scope).toMatchObject({
      botId: 'bot-a',
      projectKey,
      worktreeId: 'W1',
      runId: 'run-t01-rel2',
      dispatchId: 't01-d3',
      permissions: {
        botPrivate: 'rw',
        botProject: 'rw',
        projectShared: 'ro',
        sessionScratch: 'rw'
      }
    })
    const origBeforeRevoked = value.upstream.calls.length
    const altBeforeRevoked = altUpstream.calls.length
    expect((await mcpCall(d2Tools, { tool: 'write', content: 'T01-AC03-D2-OLD' })).status).toBe(401)
    expect(value.upstream.calls.length).toBe(origBeforeRevoked)
    expect(altUpstream.calls.length).toBe(altBeforeRevoked)

    const { dispatchTools } = createT02RpcFixture(value)
    const mainD1 = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't01-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(mainD1).toMatchObject({
      ok: true,
      botId: 'bot-a',
      dispatchId: 't01-d1',
      runId: 'run-t01-rel',
      worktreeId: 'W1',
      ctx: {
        botId: 'bot-a',
        actorId: 'user-owner',
        projectKey,
        worktreeId: 'W1',
        runId: 'run-t01-rel',
        dispatchId: 't01-d1',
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
    const origBeforeD1 = value.upstream.calls.length
    const altBeforeD1 = altUpstream.calls.length
    const d1Recall = await mcpCall(mainD1.tools!, {
      tool: 'recall',
      query: 'T01-AC03-D1-MARKER'
    })
    expect(d1Recall.status).toBe(200)
    expect(d1Recall.json.items).toEqual([
      expect.objectContaining({ content: 'T01-AC03-D1-MARKER' })
    ])
    expect(value.upstream.calls.length).toBe(origBeforeD1 + 1)
    expect(altUpstream.calls.length).toBe(altBeforeD1)
    expect(value.upstream.calls.at(-1)!.bank).toBe('kb-bot-a')
    expect(value.upstream.calls.at(-1)!.scope).toMatchObject({
      botId: 'bot-a',
      projectKey,
      worktreeId: 'W1',
      runId: 'run-t01-rel',
      dispatchId: 't01-d1',
      caller: { kind: 'bot', id: 'bot-a' },
      permissions: {
        botPrivate: 'rw',
        botProject: 'rw',
        projectShared: 'ro',
        sessionScratch: 'none'
      }
    })

    const mainD3 = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't01-d3' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(mainD3).toMatchObject({
      ok: true,
      botId: 'bot-a',
      dispatchId: 't01-d3',
      runId: 'run-t01-rel2',
      worktreeId: 'W1',
      ctx: {
        projectKey,
        worktreeId: 'W1',
        runId: 'run-t01-rel2',
        dispatchId: 't01-d3',
        permissions: {
          botPrivate: 'rw',
          botProject: 'rw',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    })
    const origBeforeD3 = value.upstream.calls.length
    const altBeforeD3 = altUpstream.calls.length
    const d3Recall = await mcpCall(mainD3.tools!, {
      tool: 'recall',
      query: 'T01-AC03-D3-MARKER'
    })
    expect(d3Recall.status).toBe(200)
    expect(altUpstream.calls.length).toBe(altBeforeD3 + 1)
    expect(value.upstream.calls.length).toBe(origBeforeD3)
    expect(altUpstream.calls.at(-1)!.scope).toMatchObject({
      botId: 'bot-a',
      projectKey,
      worktreeId: 'W1',
      runId: 'run-t01-rel2',
      dispatchId: 't01-d3',
      permissions: {
        botPrivate: 'rw',
        botProject: 'rw',
        projectShared: 'ro',
        sessionScratch: 'none'
      }
    })
  })
}
