import { expect, it } from 'vitest'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { rpcResult } from './worker-memory-s08-rpc-fixture'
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
  tools?: SessionMcpTools
}

export function registerS08T02GrantLifecycleCases(harness: GrantHarnessFactory): void {
  it('S08/T02-AC03 rejects a fixture-granted user after worktree binding drift, revocation or expiry with zero forward and no verifier notifications, and re-issues on a fresh authenticated request only while valid', async () => {
    const value = await harness({
      defaultActorId: 'legacy-actor',
      toolOperations: EXPERIENCE_TOOL_OPERATIONS,
      extraTools: EXPERIENCE_TOOLS
    })
    const { projectKey, botA } = await linkGrantProject(value)
    seedGrantDispatches(value)
    const d1Tools = await bindGrantWorker(value, 'grant-d1-worker', 'grant-d1')
    expect((await mcpCall(d1Tools, { tool: 'write', content: 'T02-LIFE-D1-MARKER' })).status).toBe(
      200
    )
    value.db.exec(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = 'grant-d1'`)
    await value.service.releaseWorkerMemoryDispatch('grant-d1', 'released')
    botA.projectId = undefined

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
    const state: FixtureGrantState = { grants: [grant], clock }
    const { dispatchTools } = createFixtureRpcFixture(value, state)
    const shareCaller: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'share-device' }
    const shareOptions = {
      pairedDeviceId: 'share-device',
      clientKind: 'runtime' as const,
      callerScope: shareScopeFor('user-accept')
    }

    const user = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d1' }, shareCaller, shareOptions)
    )
    expect(user).toMatchObject({ ok: true })
    expect((await mcpCall(user.tools!, { tool: 'experience.list', query: 'all' })).status).toBe(200)
    let forwarded = value.upstream.calls.length

    value.db.exec(`UPDATE worker_dispatches SET worktree_id = 'W2' WHERE dispatch_id = 'grant-d1'`)
    expect((await mcpCall(user.tools!, { tool: 'experience.list', query: 'all' })).status).toBe(401)
    const changedBinding = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d1' }, shareCaller, shareOptions)
    )
    expect(changedBinding).toMatchObject({ ok: false, reason: 'invalid_dispatch' })
    expect(value.upstream.calls.length).toBe(forwarded)
    value.db.exec(`UPDATE worker_dispatches SET worktree_id = 'W1' WHERE dispatch_id = 'grant-d1'`)

    const fresh = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d1' }, shareCaller, shareOptions)
    )
    expect(fresh).toMatchObject({ ok: true })
    grant.revoked = true
    expect((await mcpCall(fresh.tools!, { tool: 'experience.getMode' })).status).toBe(401)
    const revoked = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d1' }, shareCaller, shareOptions)
    )
    expect(revoked).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    expect(value.upstream.calls.length).toBe(forwarded)

    grant.revoked = false
    grant.expiresAt = clock.now + 60_000
    const renewed = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d1' }, shareCaller, shareOptions)
    )
    expect(renewed).toMatchObject({ ok: true })
    expect((await mcpCall(renewed.tools!, { tool: 'experience.getMode' })).status).toBe(200)
    forwarded = value.upstream.calls.length
    clock.now = grant.expiresAt
    expect((await mcpCall(renewed.tools!, { tool: 'experience.getMode' })).status).toBe(401)
    const expired = rpcResult<DispatchResult>(
      await dispatchTools({ dispatchId: 'grant-d1' }, shareCaller, shareOptions)
    )
    expect(expired).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    expect(value.upstream.calls.length).toBe(forwarded)

    expect(
      value.state.starts.some((entry) => entry.sessionId.startsWith('dispatch-verifier:'))
    ).toBe(false)
    expect(value.state.beforeTurn).toEqual([])
    expect(value.state.afterTurn).toEqual([])
  })
}
