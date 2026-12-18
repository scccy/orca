import { expect, it } from 'vitest'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import { createT02RpcFixture, rpcResult } from './worker-memory-s08-rpc-fixture'
import type { S08Harness } from './worker-memory-s08-fixtures'
import { mcpCall } from './worker-memory-test-support'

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

export function registerS08T02AuthCases(
  harness: (options?: { defaultActorId?: string }) => Promise<S08Harness>
): void {
  it('S08/T02-AC03 decouples the user verifier caller from actorId, serves independently authorized humans through the shared RPC entry, and rejects revoked, old-credential, forged and unbound requests with zero forward', async () => {
    const value = await harness({ defaultActorId: 'legacy-actor' })
    value.db.exec(`
        INSERT INTO runs VALUES ('run-t02-auth', 'chat-bot-a');
        INSERT INTO dispatch_contexts VALUES
          ('t02-d1', 'run-t02-auth', 'chat-bot-a', 't02-d1-worker', 30, 'dispatched'),
          ('t02-d2', 'run-t02-auth', 'chat-bot-a', 't02-d2-worker', 31, 'dispatched');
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
        shareId: 'share-user-accept',
        accountId: 'user-accept',
        email: 'accept@example.test',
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
    expect((await mcpCall(d1Tools, { tool: 'write', content: 'T02-AUTH-D1-MARKER' })).status).toBe(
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
    expect((await mcpCall(d2Tools, { tool: 'write', content: 'T02-AUTH-D2-MARKER' })).status).toBe(
      200
    )

    const { dispatchTools } = createT02RpcFixture(value)
    const shareCaller: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'share-device' }
    const shareScope: RpcCallerScope = {
      kind: 'bot-share',
      botId: 'bot-a',
      accountId: 'user-accept'
    }
    const shareOptions = {
      pairedDeviceId: 'share-device',
      clientKind: 'runtime' as const,
      callerScope: shareScope
    }
    const authed = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, shareCaller, shareOptions)
    )
    expect(authed).toMatchObject({
      ok: true,
      botId: 'bot-a',
      dispatchId: 't02-d1',
      runId: 'run-t02-auth',
      worktreeId: 'W1',
      ctx: {
        botId: 'bot-a',
        actorId: 'legacy-actor',
        projectKey,
        worktreeId: 'W1',
        runId: 'run-t02-auth',
        dispatchId: 't02-d1',
        sessionId: 'dispatch-verifier:t02-d1:user-accept',
        sessionRole: 'bot-chat',
        caller: { kind: 'user', id: 'user-accept' },
        permissions: {
          botPrivate: 'none',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    })
    const authedRecall = await mcpCall(authed.tools!, {
      tool: 'recall',
      query: 'T02-AUTH-D1-MARKER'
    })
    expect(authedRecall.status).toBe(200)
    expect(authedRecall.json.items).toEqual([
      expect.objectContaining({ content: 'T02-AUTH-D1-MARKER' })
    ])
    const authedCall = value.upstream.calls.at(-1)!
    expect(authedCall.scope).toMatchObject({
      botId: 'bot-a',
      actorId: 'legacy-actor',
      projectKey,
      worktreeId: 'W1',
      runId: 'run-t02-auth',
      dispatchId: 't02-d1',
      sessionId: 'dispatch-verifier:t02-d1:user-accept',
      caller: { kind: 'user', id: 'user-accept' },
      permissions: {
        botPrivate: 'none',
        botProject: 'none',
        projectShared: 'ro',
        sessionScratch: 'none'
      }
    })
    expect(authedCall.bank).toBe('kb-bot-a')

    let forwarded = value.upstream.calls.length
    expect((await mcpCall(d1Tools, { tool: 'write', content: 'T02-AUTH-OLD' })).status).toBe(401)
    expect(value.upstream.calls.length).toBe(forwarded)
    expect(
      (
        await mcpCall(
          authed.tools!,
          { tool: 'recall', query: 'T02-AUTH-D1-MARKER' },
          {
            'x-orca-memory-caller-id': 'bot-a',
            'x-orca-memory-dispatch-id': 't02-d2'
          }
        )
      ).status
    ).toBe(403)
    expect(value.upstream.calls.length).toBe(forwarded)
    const crossBot = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, shareCaller, {
        ...shareOptions,
        callerScope: { kind: 'bot-share', botId: 'bot-b', accountId: 'user-accept' }
      })
    )
    expect(crossBot).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    expect(value.upstream.calls.length).toBe(forwarded)
    value.db.exec(`
        INSERT INTO dispatch_contexts VALUES
          ('t02-unbound', 'run-t02-auth', 'chat-bot-a', 't02-unbound-worker', 60, 'completed');
        INSERT INTO worker_dispatches VALUES ('t02-unbound', 'W1', 60);
      `)
    const unbound = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-unbound' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(unbound).toMatchObject({ ok: false, reason: 'invalid_dispatch' })
    const unknown = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-missing' }, DESKTOP_RPC_CALLER)
    )
    expect(unknown).toMatchObject({ ok: false, reason: 'invalid_dispatch' })
    expect(value.upstream.calls.length).toBe(forwarded)

    botA.projectId = undefined
    const demotedMain = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(demotedMain).toMatchObject({ ok: false, reason: 'project_not_authorized' })
    expect(value.upstream.calls.length).toBe(forwarded)
    expect(
      (
        await mcpCall(authed.tools!, {
          tool: 'recall',
          query: 'T02-AUTH-D1-MARKER'
        })
      ).status
    ).toBe(200)
    forwarded = value.upstream.calls.length

    botA.shares = []
    const revokedRpc = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, shareCaller, shareOptions)
    )
    expect(revokedRpc).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    expect(value.upstream.calls.length).toBe(forwarded)
    expect(
      (
        await mcpCall(authed.tools!, {
          tool: 'recall',
          query: 'T02-AUTH-D1-MARKER'
        })
      ).status
    ).toBe(401)
    expect(value.upstream.calls.length).toBe(forwarded)

    const currentD2Tools = await value.service.resolveWorkerMemoryTools({
      binding: d2Binding,
      provider: 'codex',
      workspaceId: 'W1',
      launchDirectory: value.sharedDir
    })
    expect(
      (await mcpCall(currentD2Tools, { tool: 'recall', query: 'T02-AUTH-D2-MARKER' })).status
    ).toBe(200)
    expect(
      (await mcpCall(currentD2Tools, { tool: 'write', content: 'T02-AUTH-D2-WRITE' })).status
    ).toBe(403)
    expect(
      value.state.starts.some((entry) => entry.sessionId.startsWith('dispatch-verifier:'))
    ).toBe(false)
    expect(value.state.afterTurn).toEqual([])
  })
}
