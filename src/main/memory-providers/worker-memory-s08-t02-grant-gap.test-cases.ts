import { expect, it } from 'vitest'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../runtime/rpc/callers/rpc-caller-identity'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { createT02RpcFixture, rpcResult, rpcResultOk } from './worker-memory-s08-rpc-fixture'
import {
  ACCEPTANCE_TOOLS,
  EXPERIENCE_TOOL_OPERATIONS,
  EXPERIENCE_TOOLS,
  acceptedAccountShare,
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

export function registerS08T02GrantGapCases(harness: GrantHarnessFactory): void {
  it('S08/T02-AC03 keeps the production entry read-only for owner and shared humans with no private acceptance tool access, rejecting no-identity and self-reported session callers with zero forward, while a fixture-granted user succeeds only through the fixture', async () => {
    const value = await harness({
      defaultActorId: 'legacy-actor',
      toolOperations: EXPERIENCE_TOOL_OPERATIONS,
      extraTools: EXPERIENCE_TOOLS
    })
    const { projectKey, botA } = await linkGrantProject(value)
    seedGrantDispatches(value)
    const d1Tools = await bindGrantWorker(value, 'grant-d1-worker', 'grant-d1')
    expect((await mcpCall(d1Tools, { tool: 'write', content: 'T02-GAP-D1-MARKER' })).status).toBe(
      200
    )
    value.db.exec(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = 'grant-d1'`)
    await value.service.releaseWorkerMemoryDispatch('grant-d1', 'released')
    value.db.exec(`
      INSERT INTO dispatch_contexts VALUES ('grant-unbound', 'run-grant', 'chat-bot-a', 'grant-unbound-worker', 72, 'completed');
      INSERT INTO worker_dispatches VALUES ('grant-unbound', 'W1', 72);
    `)
    let forwarded = value.upstream.calls.length
    const productionBefore = createT02RpcFixture(value).dispatchTools
    const unbound = rpcResult<DispatchResult>(
      await productionBefore({ dispatchId: 'grant-unbound' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(unbound).toMatchObject({ ok: false, reason: 'invalid_dispatch' })
    expect(value.upstream.calls.length).toBe(forwarded)
    const originalConfig = value.provider.getSessionMcpConfig!
    value.provider.getSessionMcpConfig = async (ctx, auth) => {
      const config = await originalConfig(ctx, auth)
      return config
        ? { ...config, headers: { ...config.headers, 'x-fake-key': 'changed-key' } }
        : config
    }
    const mismatch = rpcResult<DispatchResult>(
      await productionBefore({ dispatchId: 'grant-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(mismatch).toMatchObject({ ok: false, reason: 'provider_unavailable' })
    expect(value.upstream.calls.length).toBe(forwarded)
    value.provider.getSessionMcpConfig = originalConfig
    botA.projectId = undefined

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
      expiresAt: 2_000_000
    }
    const grantState: FixtureGrantState = { grants: [grant], clock: { now: 1_000_000 } }
    const production = createT02RpcFixture(value).dispatchTools
    const fixture = createFixtureRpcFixture(value, grantState).dispatchTools
    const shareCaller: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'share-device' }
    const shareOptions = {
      pairedDeviceId: 'share-device',
      clientKind: 'runtime' as const,
      callerScope: shareScopeFor('user-accept')
    }

    forwarded = value.upstream.calls.length
    const mainDenied = rpcResult<DispatchResult>(
      await production({ dispatchId: 'grant-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(mainDenied).toMatchObject({ ok: false, reason: 'project_not_authorized' })

    const shared = rpcResult<DispatchResult>(
      await production({ dispatchId: 'grant-d1' }, shareCaller, shareOptions)
    )
    expect(shared).toMatchObject({
      ok: true,
      ctx: {
        actorId: 'legacy-actor',
        caller: { kind: 'user', id: 'user-accept' },
        sessionId: 'dispatch-verifier:grant-d1:user-accept',
        permissions: {
          botPrivate: 'none',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    })
    expect((await mcpCall(shared.tools!, { tool: 'experience.list', query: 'all' })).status).toBe(
      403
    )
    expect(
      (await mcpCall(shared.tools!, { tool: 'write', content: 'T02-GAP-SHARED-WRITE' })).status
    ).toBe(403)

    const owner = rpcResult<DispatchResult>(
      await production({ dispatchId: 'grant-d1' }, DESKTOP_RPC_CALLER)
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
    expect((await mcpCall(owner.tools!, { tool: 'experience.list', query: 'all' })).status).toBe(
      403
    )

    const noIdentity = rpcResult<DispatchResult>(
      await production({ dispatchId: 'grant-d1' }, LOCAL_CLI_RPC_CALLER)
    )
    expect(noIdentity).toMatchObject({ ok: false, reason: 'invalid_caller' })
    const selfReportedBot = rpcResult<DispatchResult>(
      await production({ dispatchId: 'grant-d1' }, LOCAL_CLI_RPC_CALLER, {
        sessionId: 'chat-bot-a'
      })
    )
    expect(selfReportedBot).toMatchObject({ ok: false, reason: 'project_not_authorized' })
    const selfReportedUser = await production({ dispatchId: 'grant-d1' }, LOCAL_CLI_RPC_CALLER, {
      sessionId: 'user-accept'
    })
    expect('result' in selfReportedUser).toBe(false)
    if ('error' in selfReportedUser) {
      expect(selfReportedUser.error.code).toBe('session_caller_unknown')
    }
    const forged = await production(
      {
        dispatchId: 'grant-d1',
        caller: { kind: 'user', id: 'user-accept' },
        actorId: 'legacy-actor',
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
    expect('result' in forged && rpcResultOk(forged.result)).toBe(false)
    value.bots[1]!.shares = [acceptedAccountShare('user-accept', 'share-bot-b')]
    const crossBot = rpcResult<DispatchResult>(
      await production({ dispatchId: 'grant-d1' }, shareCaller, {
        ...shareOptions,
        callerScope: shareScopeFor('user-accept', 'bot-b')
      })
    )
    expect(crossBot).toMatchObject({ ok: false, reason: 'caller_not_allowed' })
    expect(value.upstream.calls.length).toBe(forwarded)

    const fixtureUser = rpcResult<DispatchResult>(
      await fixture({ dispatchId: 'grant-d1' }, shareCaller, shareOptions)
    )
    expect(fixtureUser).toMatchObject({
      ok: true,
      ctx: {
        actorId: 'legacy-actor',
        caller: { kind: 'user', id: 'user-accept' },
        permissions: {
          botPrivate: 'rw',
          botProject: 'none',
          projectShared: 'ro',
          sessionScratch: 'none'
        }
      }
    })
    expect(
      (await mcpCall(fixtureUser.tools!, { tool: 'experience.list', query: 'all' })).status
    ).toBe(200)
    expect(value.upstream.calls.length).toBe(forwarded + 1)
    expect(
      value.state.starts.some((entry) => entry.sessionId.startsWith('dispatch-verifier:'))
    ).toBe(false)
    expect(value.state.afterTurn).toEqual([])
  })
}
