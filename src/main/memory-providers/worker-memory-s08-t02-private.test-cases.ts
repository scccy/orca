import { expect, it } from 'vitest'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import type { MemoryMcpToolOperation } from '../../shared/memory-providers/memory-provider-schemas'
import { createT02RpcFixture, rpcResult } from './worker-memory-s08-rpc-fixture'
import type { S08Harness } from './worker-memory-s08-fixtures'
import { mcpCall } from './worker-memory-test-support'

type DispatchResult = {
  ok: boolean
  reason?: string
  ctx?: Record<string, unknown>
  tools?: SessionMcpTools
}

const ACCEPTANCE_TOOL_OPERATIONS: MemoryMcpToolOperation[] = [
  { name: 'recall', access: 'read' },
  { name: 'write', access: 'write' },
  { name: 'accept_experience', access: 'write', scope: 'botPrivate' }
]

export function registerS08T02PrivateCases(
  harness: (options?: {
    defaultActorId?: string
    toolOperations?: MemoryMcpToolOperation[]
    extraTools?: string[]
  }) => Promise<S08Harness>
): void {
  it('S08/T02-AC03 keeps human private-bank acceptance refused because no trusted host grant exists, while the original main Bot can route acceptance and owner/read-only share, no-identity and forged callers cannot escalate with zero forward', async () => {
    const value = await harness({
      defaultActorId: 'legacy-actor',
      toolOperations: ACCEPTANCE_TOOL_OPERATIONS,
      extraTools: ['accept_experience']
    })
    value.db.exec(`
        INSERT INTO runs VALUES ('run-t02-private', 'chat-bot-a');
        INSERT INTO dispatch_contexts VALUES
          ('t02-d1', 'run-t02-private', 'chat-bot-a', 't02-d1-worker', 70, 'dispatched'),
          ('t02-d2', 'run-t02-private', 'chat-bot-a', 't02-d2-worker', 71, 'dispatched');
        INSERT INTO worker_dispatches VALUES ('t02-d1', 'W1', 70), ('t02-d2', 'W1', 71);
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
    expect(
      (await mcpCall(d1Tools, { tool: 'write', content: 'T02-PRIVATE-D1-MARKER' })).status
    ).toBe(200)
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
    expect(
      (await mcpCall(d2Tools, { tool: 'write', content: 'T02-PRIVATE-D2-MARKER' })).status
    ).toBe(200)

    const { dispatchTools } = createT02RpcFixture(value)
    const main = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(main).toMatchObject({
      ok: true,
      botId: 'bot-a',
      dispatchId: 't02-d1',
      runId: 'run-t02-private',
      worktreeId: 'W1',
      ctx: {
        actorId: 'legacy-actor',
        caller: { kind: 'bot', id: 'bot-a' },
        sessionId: 'chat-bot-a',
        permissions: {
          botPrivate: 'rw',
          botProject: 'rw',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    })
    let forwarded = value.upstream.calls.length
    const mainAccept = await mcpCall(main.tools!, {
      tool: 'accept_experience',
      content: 'T02-PRIVATE-D1-ACCEPT'
    })
    expect(mainAccept.status).toBe(200)
    expect(mainAccept.json).toMatchObject({ ok: true, accepted: true, tool: 'accept_experience' })
    expect(value.upstream.calls.length).toBe(forwarded + 1)
    const mainAcceptCall = value.upstream.calls.at(-1)!
    expect(mainAcceptCall.scope).toMatchObject({
      botId: 'bot-a',
      projectKey,
      worktreeId: 'W1',
      runId: 'run-t02-private',
      dispatchId: 't02-d1',
      caller: { kind: 'bot', id: 'bot-a' },
      permissions: {
        botPrivate: 'rw',
        botProject: 'rw',
        projectShared: 'ro',
        sessionScratch: 'none'
      }
    })
    expect(mainAcceptCall.bank).toBe('kb-bot-a')
    forwarded = value.upstream.calls.length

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
    const human = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, shareCaller, shareOptions)
    )
    expect(human).toMatchObject({
      ok: true,
      ctx: {
        actorId: 'legacy-actor',
        caller: { kind: 'user', id: 'user-accept' },
        sessionId: 'dispatch-verifier:t02-d1:user-accept',
        permissions: {
          botPrivate: 'none',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    })
    expect(
      (await mcpCall(human.tools!, { tool: 'recall', query: 'T02-PRIVATE-D1-MARKER' })).status
    ).toBe(200)
    forwarded = value.upstream.calls.length
    expect(
      (
        await mcpCall(human.tools!, {
          tool: 'accept_experience',
          content: 'T02-PRIVATE-HUMAN-ESCALATE'
        })
      ).status
    ).toBe(403)
    expect(value.upstream.calls.length).toBe(forwarded)

    const owner = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, DESKTOP_RPC_CALLER)
    )
    expect(owner).toMatchObject({
      ok: true,
      ctx: {
        actorId: 'legacy-actor',
        caller: { kind: 'user', id: 'legacy-actor' },
        permissions: {
          botPrivate: 'none',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    })
    expect(
      (
        await mcpCall(owner.tools!, {
          tool: 'accept_experience',
          content: 'T02-PRIVATE-OWNER-ESCALATE'
        })
      ).status
    ).toBe(403)
    expect(value.upstream.calls.length).toBe(forwarded)

    const noIdentity = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, LOCAL_CLI_RPC_CALLER)
    )
    expect(noIdentity).toMatchObject({ ok: false, reason: 'invalid_caller' })
    const forgedSession = await dispatchTools({ dispatchId: 't02-d1' }, LOCAL_CLI_RPC_CALLER, {
      sessionId: 'user-accept'
    })
    if ('result' in forgedSession) {
      expect(rpcResult<DispatchResult>(forgedSession)).toMatchObject({ ok: false })
    } else {
      expect(forgedSession.error.code).toBe('session_caller_unknown')
    }
    const forgedShare = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, shareCaller, {
        ...shareOptions,
        callerScope: { kind: 'bot-share', botId: 'bot-a', accountId: 'user-not-shared' }
      })
    )
    expect(forgedShare).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    const crossBotShare = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, shareCaller, {
        ...shareOptions,
        callerScope: { kind: 'bot-share', botId: 'bot-b', accountId: 'user-accept' }
      })
    )
    expect(crossBotShare).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    expect(value.upstream.calls.length).toBe(forwarded)

    botA.projectId = undefined
    const demotedMain = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(demotedMain).toMatchObject({ ok: false, reason: 'project_not_authorized' })
    expect(
      (await mcpCall(main.tools!, { tool: 'recall', query: 'T02-PRIVATE-D1-MARKER' })).status
    ).toBe(401)
    expect(value.upstream.calls.length).toBe(forwarded)
    expect(
      (await mcpCall(human.tools!, { tool: 'recall', query: 'T02-PRIVATE-D1-MARKER' })).status
    ).toBe(200)
    forwarded = value.upstream.calls.length
    expect(
      (
        await mcpCall(human.tools!, {
          tool: 'accept_experience',
          content: 'T02-PRIVATE-HUMAN-AFTER-DEMOTE'
        })
      ).status
    ).toBe(403)
    expect(value.upstream.calls.length).toBe(forwarded)

    botA.shares = []
    const revokedShare = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 't02-d1' }, shareCaller, shareOptions)
    )
    expect(revokedShare).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    expect(
      (await mcpCall(human.tools!, { tool: 'recall', query: 'T02-PRIVATE-D1-MARKER' })).status
    ).toBe(401)
    expect(value.upstream.calls.length).toBe(forwarded)
    const currentD2Tools = await value.service.resolveWorkerMemoryTools({
      binding: d2Binding,
      provider: 'codex',
      workspaceId: 'W1',
      launchDirectory: value.sharedDir
    })
    expect(
      (await mcpCall(currentD2Tools, { tool: 'recall', query: 'T02-PRIVATE-D2-MARKER' })).status
    ).toBe(200)
    expect(
      (await mcpCall(currentD2Tools, { tool: 'write', content: 'T02-PRIVATE-D2-WRITE' })).status
    ).toBe(403)
    expect(
      value.state.starts.some((entry) => entry.sessionId.startsWith('dispatch-verifier:'))
    ).toBe(false)
    expect(value.state.afterTurn).toEqual([])
  })
}
