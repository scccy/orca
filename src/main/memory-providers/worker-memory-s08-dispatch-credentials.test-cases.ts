import { expect, it } from 'vitest'
import { LOCAL_CLI_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { rpcResult } from './worker-memory-s08-rpc-fixture'
import { DispatchMemoryBindings } from './memory-dispatch-bindings'
import {
  bindGrantWorker,
  createFixtureRpcFixture,
  linkGrantProject,
  seedGrantDispatches,
  type GrantHarnessFactory
} from './worker-memory-s08-t02-grant-fixture'
import { mcpCall } from './worker-memory-test-support'

type DispatchResult = {
  ok: boolean
  reason?: string
  tools?: SessionMcpTools
}

export function registerS08DispatchCredentialCases(harness: GrantHarnessFactory): void {
  it('S08/T02-AC03 keeps session-scoped authorization headers out of the dispatch snapshot while validating the current verifier credential and rejecting static header drift', async () => {
    const value = await harness()
    await linkGrantProject(value)
    seedGrantDispatches(value)
    const originalGetConfig = value.provider.getSessionMcpConfig
    let staticHeader = 'stable'
    let includeAuthorization = true
    value.provider.getSessionMcpConfig = async (ctx, auth) => {
      const config = await originalGetConfig?.(ctx, auth)
      if (!config) {
        return config ?? null
      }
      const headers: Record<string, string> = {
        ...config.headers,
        'x-static-config': staticHeader
      }
      if (includeAuthorization) {
        headers.authorization = `Bearer scoped-credential-${ctx.sessionId}`
      } else {
        delete headers.authorization
      }
      return { ...config, headers }
    }
    const d1Tools = await bindGrantWorker(value, 'cred-snap-worker', 'grant-d1')
    expect(
      (await mcpCall(d1Tools, { tool: 'write', content: 'T02-CRED-SNAP-MARKER' })).status
    ).toBe(200)
    const bindings: unknown = Reflect.get(value.service, 'dispatchBindings')
    if (!(bindings instanceof DispatchMemoryBindings)) {
      throw new Error('Missing dispatch bindings')
    }
    const snapshot = bindings.get('grant-d1')
    expect(snapshot?.upstream?.headers).toMatchObject({
      authorization: '<session-scoped>',
      'x-fake-bank': 'kb-bot-a',
      'x-static-config': 'stable'
    })
    expect(snapshot?.upstream?.headers?.['x-fake-key']).toMatch(/^sha256:/)
    expect(JSON.stringify(snapshot)).not.toContain('scoped-credential')
    expect(JSON.stringify(snapshot)).not.toContain('bot-key-bot-a-secret')
    value.db.exec(`UPDATE dispatch_contexts SET status = 'completed' WHERE id = 'grant-d1'`)
    await value.service.releaseWorkerMemoryDispatch('grant-d1', 'released')

    const { dispatchTools } = createFixtureRpcFixture(value, { grants: [], clock: { now: 0 } })
    const verify = () =>
      dispatchTools({ dispatchId: 'grant-d1' }, LOCAL_CLI_RPC_CALLER, { sessionId: 'chat-bot-a' })
    const main = rpcResult<DispatchResult>(await verify())
    expect(main.ok).toBe(true)
    const callsBefore = value.upstream.calls.length
    expect(
      (await mcpCall(main.tools!, { tool: 'recall', query: 'T02-CRED-SNAP-MARKER' })).status
    ).toBe(200)
    expect(value.upstream.calls.length).toBe(callsBefore + 1)
    expect(value.upstream.calls.at(-1)?.authorization).toBe('Bearer scoped-credential-chat-bot-a')

    staticHeader = 'drifted'
    const drifted = rpcResult<DispatchResult>(await verify())
    expect(drifted).toMatchObject({ ok: false, reason: 'provider_unavailable' })
    const driftBefore = value.upstream.calls.length
    expect(
      (await mcpCall(main.tools!, { tool: 'recall', query: 'T02-CRED-SNAP-MARKER' })).status
    ).toBe(401)
    expect(value.upstream.calls.length).toBe(driftBefore)

    staticHeader = 'stable'
    includeAuthorization = false
    expect(rpcResult<DispatchResult>(await verify())).toMatchObject({
      ok: false,
      reason: 'provider_unavailable'
    })
    includeAuthorization = true
    const fresh = rpcResult<DispatchResult>(await verify())
    expect(fresh.ok).toBe(true)
    expect(
      (await mcpCall(fresh.tools!, { tool: 'recall', query: 'T02-CRED-SNAP-MARKER' })).status
    ).toBe(200)
  })
}
