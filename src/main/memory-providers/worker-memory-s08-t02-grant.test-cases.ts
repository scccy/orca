import { expect, it } from 'vitest'
import {
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../runtime/rpc/callers/rpc-caller-identity'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { rpcResult, rpcResultOk } from './worker-memory-s08-rpc-fixture'
import { DispatchMemoryBindings } from './memory-dispatch-bindings'
import { bearer, urlServer } from './worker-memory-s08-mcp-contract.test-fixture'
import {
  ACCEPTANCE_TOOLS,
  EXPERIENCE_TOOL_OPERATIONS,
  EXPERIENCE_TOOLS,
  bindGrantWorker,
  createFixtureRpcFixture,
  linkGrantProject,
  seedGrantDispatches,
  shareScopeFor,
  type FixtureDispatchGrant,
  type FixtureGrantState,
  type GrantHarnessFactory
} from './worker-memory-s08-t02-grant-fixture'
import { mcpCall } from './worker-memory-test-support'

type DispatchResult = {
  ok: boolean
  reason?: string
  ctx?: Record<string, unknown>
  tools?: SessionMcpTools
}

const ACCEPTANCE_CALLS = [
  { tool: 'experience.list', args: { query: 'all' } },
  { tool: 'experience.getMode', args: {} },
  { tool: 'experience.decide', args: { documentId: 'doc-1', decision: 'accept' } },
  { tool: 'experience.promote', args: { documentId: 'doc-1' } }
]

const FORBIDDEN_CALLS = [
  { tool: 'recall', query: 'T02-GRANT-D1-MARKER' },
  { tool: 'write', content: 'T02-GRANT-FORBIDDEN' },
  { tool: 'experience.setMode', mode: 'auto' },
  { tool: 'experience.unknown' }
]

export function registerS08T02GrantCases(harness: GrantHarnessFactory): void {
  it('S08/T02-AC03 lets an isolated fixture-granted user call only the listed D1 private acceptance tools through the real relay after release and main Bot revocation, rejecting other tools, users, dispatches, binding drift, revocation and expiry with zero forward', async () => {
    const value = await harness({
      defaultActorId: 'legacy-actor',
      toolOperations: EXPERIENCE_TOOL_OPERATIONS,
      extraTools: EXPERIENCE_TOOLS
    })
    const { projectKey, botA } = await linkGrantProject(value)
    seedGrantDispatches(value)
    const d1Tools = await bindGrantWorker(value, 'grant-d1-worker', 'grant-d1')
    expect((await mcpCall(d1Tools, { tool: 'write', content: 'T02-GRANT-D1-MARKER' })).status).toBe(
      200
    )
    const workerAuth = bearer(d1Tools, urlServer(d1Tools, 'memory-fake-mem'))
    const bindings: unknown = Reflect.get(value.service, 'dispatchBindings')
    if (!(bindings instanceof DispatchMemoryBindings)) {
      throw new Error('Missing dispatch bindings')
    }
    const snapshot = bindings.get('grant-d1')
    expect(snapshot).toMatchObject({
      dispatchId: 'grant-d1',
      runId: 'run-grant',
      botId: 'bot-a',
      projectKey,
      worktreeId: 'W1',
      providerId: 'fake-mem'
    })
    expect(JSON.stringify(snapshot)).not.toContain(workerAuth.replace(/^Bearer /, ''))
    expect(Object.keys(snapshot ?? {})).not.toContain('token')
    value.db.exec(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = 'grant-d1'`)
    await value.service.releaseWorkerMemoryDispatch('grant-d1', 'released')
    const d2Tools = await bindGrantWorker(value, 'grant-d2-worker', 'grant-d2')
    expect((await mcpCall(d2Tools, { tool: 'write', content: 'T02-GRANT-D2-MARKER' })).status).toBe(
      200
    )
    expect((await mcpCall(d2Tools, { tool: 'recall', query: 'T02-GRANT-D2-MARKER' })).status).toBe(
      200
    )

    const clock = { now: 1_000_000 }
    const grant: FixtureDispatchGrant = {
      dispatchId: 'grant-d1',
      accountId: 'user-accept',
      botId: 'bot-a',
      projectKey,
      providerId: 'fake-mem',
      bankId: 'kb-bot-a',
      runId: 'run-grant',
      worktreeId: 'W1',
      permissions: {
        botPrivate: 'rw',
        botProject: 'none',
        projectShared: 'ro',
        sessionScratch: 'none'
      },
      tools: ACCEPTANCE_TOOLS,
      expiresAt: clock.now + 60_000
    }
    const grantState: FixtureGrantState = { grants: [grant], clock }
    const { dispatchTools } = createFixtureRpcFixture(value, grantState)
    const shareCaller: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'share-device' }
    const shareScope = shareScopeFor('user-accept')
    const shareOptions = {
      pairedDeviceId: 'share-device',
      clientKind: 'runtime' as const,
      callerScope: shareScope
    }

    botA.projectId = undefined
    let forwarded = value.upstream.calls.length
    const mainDenied = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(mainDenied).toMatchObject({ ok: false, reason: 'project_not_authorized' })
    expect(value.upstream.calls.length).toBe(forwarded)

    grant.providerId = 'fake-mem-alt'
    const wrongProvider = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d1' }, shareCaller, shareOptions)
    )
    expect(wrongProvider).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    grant.providerId = 'fake-mem'
    const user = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d1' }, shareCaller, shareOptions)
    )
    expect(user).toMatchObject({
      ok: true,
      botId: 'bot-a',
      dispatchId: 'grant-d1',
      runId: 'run-grant',
      worktreeId: 'W1',
      ctx: {
        botId: 'bot-a',
        actorId: 'legacy-actor',
        projectKey,
        worktreeId: 'W1',
        runId: 'run-grant',
        dispatchId: 'grant-d1',
        sessionId: 'dispatch-verifier:grant-d1:user-accept',
        sessionRole: 'bot-chat',
        caller: { kind: 'user', id: 'user-accept' },
        permissions: {
          botPrivate: 'rw',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    })
    const server = urlServer(user.tools!, 'memory-fake-mem')
    expect(server.url).toContain('/memory-mcp/fake-mem/mcp')
    expect(user).not.toHaveProperty('binding')
    expect(user).not.toHaveProperty('upstream')
    expect(JSON.stringify(user)).not.toContain(value.upstream.url)
    expect(JSON.stringify(user)).not.toContain('bot-key-bot-a-secret')
    expect(bearer(user.tools!, server)).not.toBe(workerAuth)
    expect(JSON.stringify(user.tools)).not.toContain('bot-key-bot-a-secret')
    expect(JSON.stringify(user.tools)).not.toContain(value.upstream.url)

    for (const { tool, args } of ACCEPTANCE_CALLS) {
      const before = value.upstream.calls.length
      const response = await mcpCall(user.tools!, { tool, ...args })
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
      expect(call.authorization).toBe('Bearer bot-key-bot-a-secret')
      expect(call.headers).toMatchObject({
        'x-orca-memory-provider': 'fake-mem',
        'x-orca-memory-bot-id': 'bot-a',
        'x-orca-memory-session-id': 'dispatch-verifier:grant-d1:user-accept',
        'x-orca-memory-session-role': 'bot-chat',
        'x-orca-memory-dispatch-id': 'grant-d1',
        'x-orca-memory-run-id': 'run-grant',
        'x-orca-memory-worktree-id': 'W1',
        'x-orca-memory-caller-kind': 'user',
        'x-orca-memory-caller-id': 'user-accept'
      })
      expect(call.scope).toMatchObject({
        botId: 'bot-a',
        actorId: 'legacy-actor',
        projectKey,
        worktreeId: 'W1',
        runId: 'run-grant',
        dispatchId: 'grant-d1',
        sessionId: 'dispatch-verifier:grant-d1:user-accept',
        caller: { kind: 'user', id: 'user-accept' },
        permissions: {
          botPrivate: 'rw',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      })
      expect(call.body).toMatchObject({
        method: 'tools/call',
        params: { name: tool, arguments: args }
      })
    }

    forwarded = value.upstream.calls.length
    for (const body of FORBIDDEN_CALLS) {
      expect((await mcpCall(user.tools!, body)).status).toBe(403)
    }
    expect(
      (
        await mcpCall(
          user.tools!,
          { tool: 'experience.list', query: 'all' },
          { 'x-orca-memory-caller-id': 'bot-a' }
        )
      ).status
    ).toBe(403)
    expect(
      (
        await mcpCall(user.tools!, {
          tool: 'experience.decide',
          documentId: 'doc-1',
          decision: 'accept',
          callerId: 'bot-a'
        })
      ).status
    ).toBe(403)
    expect(value.upstream.calls.length).toBe(forwarded)

    const otherUser = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d1' }, shareCaller, {
        ...shareOptions,
        callerScope: shareScopeFor('user-other')
      })
    )
    expect(otherUser).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    const otherDispatch = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d2' }, shareCaller, shareOptions)
    )
    expect(otherDispatch).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    const forgedParams = await dispatchTools(
      {
        dispatchId: 'grant-d1',
        caller: { kind: 'user', id: 'user-accept' },
        permissions: {
          botPrivate: 'rw',
          botProject: 'rw',
          projectShared: 'rw',
          sessionScratch: 'rw'
        }
      },
      shareCaller,
      shareOptions
    )
    expect('result' in forgedParams && rpcResultOk(forgedParams.result)).toBe(false)
    expect(
      (await mcpCall(d1Tools, { tool: 'write', content: 'T02-GRANT-OLD-WORKER' })).status
    ).toBe(401)
    expect(value.upstream.calls.length).toBe(forwarded)

    expect(
      value.state.starts.some((entry) => entry.sessionId.startsWith('dispatch-verifier:'))
    ).toBe(false)
    expect(value.state.beforeTurn).toEqual([])
    expect(value.state.afterTurn).toEqual([])
  })
}
