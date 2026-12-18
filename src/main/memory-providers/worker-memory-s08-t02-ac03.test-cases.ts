import { expect, it } from 'vitest'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import { createT02RpcFixture, rpcResult } from './worker-memory-s08-rpc-fixture'
import type { S08Harness } from './worker-memory-s08-fixtures'
import { mcpCall } from './worker-memory-test-support'

export function registerS08T02Ac03Cases(
  harness: (options?: { defaultActorId?: string }) => Promise<S08Harness>
): void {
  it('S08/T02-AC03 lets the original main Bot and an authorized verifier access released D1 with their own identity, rejects old workers and unauthorized Bots, and revokes the main Bot when its current permission is withdrawn', async () => {
    const value = await harness({ defaultActorId: 'user-owner' })
    value.db.exec(`
        INSERT INTO runs VALUES ('run-t02-rel', 'chat-bot-a');
        INSERT INTO dispatch_contexts VALUES
          ('t02-d1', 'run-t02-rel', 'chat-bot-a', 't02-d1-worker', 30, 'dispatched'),
          ('t02-d2', 'run-t02-rel', 'chat-bot-a', 't02-d2-worker', 31, 'dispatched');
        INSERT INTO worker_dispatches VALUES ('t02-d1', 'W1', 30), ('t02-d2', 'W1', 31);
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
    botA.shares = [
      {
        kind: 'account',
        shareId: 'share-verifier',
        accountId: 'user-verifier',
        email: 'verifier@example.test',
        addedAt: 1,
        acceptedAt: 2
      }
    ]

    const d1Binding = await value.service.bindWorkerMemory({
      sessionId: 't02-d1-worker',
      dispatchId: 't02-d1',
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
    expect((await mcpCall(d1Tools, { tool: 'write', content: 'T02-AC03-D1-MARKER' })).status).toBe(
      200
    )
    value.db.exec(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = 't02-d1'`)
    await value.service.releaseWorkerMemoryDispatch('t02-d1', 'released')
    const d2Binding = await value.service.bindWorkerMemory({
      sessionId: 't02-d2-worker',
      dispatchId: 't02-d2',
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
    expect((await mcpCall(d2Tools, { tool: 'write', content: 'T02-AC03-D2-ACTIVE' })).status).toBe(
      200
    )
    const callsBeforeEntry = value.upstream.calls.length

    const { dispatchTools } = createT02RpcFixture(value)

    const mainBot = await dispatchTools({ dispatchId: 't02-d1' }, LOCAL_CLI_RPC_CALLER, {
      sessionId: 'chat-bot-a'
    })
    const mainResult = rpcResult<{
      ok: boolean
      botId?: string
      dispatchId?: string
      runId?: string
      worktreeId?: string
      ctx?: Record<string, unknown>
      tools?: SessionMcpTools
    }>(mainBot)
    expect(mainResult).toMatchObject({
      ok: true,
      botId: 'bot-a',
      dispatchId: 't02-d1',
      runId: 'run-t02-rel',
      worktreeId: 'W1',
      ctx: {
        botId: 'bot-a',
        botName: 'Bot Alpha',
        actorId: 'user-owner',
        projectKey,
        worktreeId: 'W1',
        runId: 'run-t02-rel',
        dispatchId: 't02-d1',
        sessionId: 'chat-bot-a',
        sessionRole: 'bot-chat',
        caller: { kind: 'bot', id: 'bot-a' },
        permissions: {
          botPrivate: 'rw',
          botProject: 'rw',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    })
    const mainRecall = await mcpCall(mainResult.tools!, {
      tool: 'recall',
      query: 'T02-AC03-D1-MARKER'
    })
    expect(mainRecall.status).toBe(200)
    expect(mainRecall.json.items).toEqual([
      expect.objectContaining({ content: 'T02-AC03-D1-MARKER' })
    ])
    const mainCall = value.upstream.calls.at(-1)!
    expect(mainCall.scope).toMatchObject({
      botId: 'bot-a',
      worktreeId: 'W1',
      runId: 'run-t02-rel',
      dispatchId: 't02-d1',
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
    expect(mainCall.bank).toBe(`kb-bot-a`)

    const userDispatch = await dispatchTools({ dispatchId: 't02-d1' }, DESKTOP_RPC_CALLER)
    const userResult = rpcResult<typeof mainResult>(userDispatch)
    expect(userResult).toMatchObject({
      ok: true,
      botId: 'bot-a',
      dispatchId: 't02-d1',
      runId: 'run-t02-rel',
      worktreeId: 'W1',
      ctx: {
        botId: 'bot-a',
        actorId: 'user-owner',
        projectKey,
        worktreeId: 'W1',
        runId: 'run-t02-rel',
        dispatchId: 't02-d1',
        sessionId: 'dispatch-verifier:t02-d1:user-owner',
        sessionRole: 'bot-chat',
        caller: { kind: 'user', id: 'user-owner' },
        permissions: {
          botPrivate: 'none',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    })
    expect(
      (await mcpCall(userResult.tools!, { tool: 'recall', query: 'T02-AC03-D1-MARKER' })).json.items
    ).toEqual([expect.objectContaining({ content: 'T02-AC03-D1-MARKER' })])
    expect(
      (await mcpCall(userResult.tools!, { tool: 'write', content: 'T02-AC03-USER-WRITE' })).status
    ).toBe(403)
    const userCall = value.upstream.calls.at(-1)!
    expect(userCall.scope).toMatchObject({
      caller: { kind: 'user', id: 'user-owner' },
      worktreeId: 'W1',
      runId: 'run-t02-rel',
      dispatchId: 't02-d1',
      permissions: {
        botPrivate: 'none',
        botProject: 'none',
        projectShared: 'ro',
        sessionScratch: 'none'
      }
    })

    const callsBeforeRejections = value.upstream.calls.length
    const workerResult = rpcResult<{ ok: boolean; reason?: string }>(
      await dispatchTools({ dispatchId: 't02-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 't02-d1-worker'
      })
    )
    expect(workerResult).toMatchObject({ ok: false, reason: 'worker_caller' })
    const otherBotResult = rpcResult<{ ok: boolean; reason?: string }>(
      await dispatchTools({ dispatchId: 't02-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-b'
      })
    )
    expect(otherBotResult).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    const forgedParams = await dispatchTools(
      {
        dispatchId: 't02-d1',
        caller: { kind: 'user', id: 'user-owner' },
        sessionId: 'chat-bot-a',
        permissions: {
          botPrivate: 'rw',
          botProject: 'rw',
          projectShared: 'rw',
          sessionScratch: 'rw'
        },
        worktreeId: 'W2',
        runId: 'run-b',
        ttlMs: 1,
        launchDirectory: '/tmp'
      },
      DESKTOP_RPC_CALLER
    )
    expect(
      !('result' in forgedParams) || rpcResult<{ ok?: boolean }>(forgedParams).ok === false
    ).toBe(true)
    expect(value.upstream.calls.length).toBe(callsBeforeRejections)
    expect((await mcpCall(d1Tools, { tool: 'recall', query: 'T02-AC03-D1-MARKER' })).status).toBe(
      401
    )

    botA.projectId = undefined
    const demotedMain = rpcResult<{ ok: boolean; reason?: string }>(
      await dispatchTools({ dispatchId: 't02-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(demotedMain).toMatchObject({ ok: false, reason: 'project_not_authorized' })
    expect(
      (await mcpCall(mainResult.tools!, { tool: 'recall', query: 'T02-AC03-D1-MARKER' })).status
    ).toBe(401)
    expect(value.upstream.calls.length).toBe(callsBeforeRejections)

    expect(
      (await mcpCall(userResult.tools!, { tool: 'recall', query: 'T02-AC03-D1-MARKER' })).status
    ).toBe(200)
    expect((await mcpCall(d2Tools, { tool: 'write', content: 'T02-AC03-D2-AFTER' })).status).toBe(
      401
    )
    const currentD2Tools = await value.service.resolveWorkerMemoryTools({
      binding: d2Binding,
      provider: 'codex',
      workspaceId: 'W1',
      launchDirectory: value.sharedDir
    })
    expect(
      (await mcpCall(currentD2Tools, { tool: 'recall', query: 'T02-AC03-D2-ACTIVE' })).status
    ).toBe(200)
    expect(
      (await mcpCall(currentD2Tools, { tool: 'write', content: 'T02-AC03-D2-AFTER' })).status
    ).toBe(403)
    expect(
      value.state.starts.some((entry) => entry.sessionId.startsWith('dispatch-verifier:'))
    ).toBe(false)
    expect(value.state.afterTurn).toEqual([])
    expect(callsBeforeEntry).toBeGreaterThan(0)
  })
}
