import { request as httpRequest } from 'node:http'
import { expect, it } from 'vitest'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { bindT02Structured, seedT02Dispatches } from './worker-memory-s08-fixtures'
import type { S08Harness } from './worker-memory-s08-fixtures'
import { mcpCall, resolveAuth, toRpcBody } from './worker-memory-test-support'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function signalSessionMcpConfig(value: S08Harness): Promise<void> {
  const original = value.provider.getSessionMcpConfig
  if (!original) {
    throw new Error('Fake provider is missing getSessionMcpConfig')
  }
  const entered = deferred()
  value.provider.getSessionMcpConfig = async (ctx, auth) => {
    const config = await original(ctx, auth)
    entered.resolve()
    return config
  }
  return entered.promise
}

function startDelayedRawCall(tools: SessionMcpTools, body: Record<string, unknown>) {
  const server = tools.servers[0]
  if (!server || !('url' in server)) {
    throw new Error('No memory MCP server configured')
  }
  const payload = JSON.stringify(toRpcBody(body))
  const authorization = resolveAuth(tools, server.headers?.authorization ?? '')
  const headers: Record<string, string | number> = {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    ...(authorization ? { authorization } : {})
  }
  let sendBody: (() => void) | undefined
  const response = new Promise<{ status: number }>((resolveResponse, reject) => {
    const req = httpRequest(server.url, { method: 'POST', headers }, (res) => {
      res.resume()
      res.on('end', () => resolveResponse({ status: res.statusCode ?? 0 }))
    })
    req.on('error', reject)
    req.flushHeaders()
    sendBody = () => req.end(payload)
  })
  return { response, sendBody: () => sendBody?.() }
}

export function registerS08T02LateCases(
  harness: (options?: { defaultActorId?: string }) => Promise<S08Harness>
): void {
  it('S08/T02-AC02 rejects a structured worker write paused after validation when the Provider switches before its body arrives, with zero forward', async () => {
    const value = await harness()
    seedT02Dispatches(value)
    const tools = await bindT02Structured(value, 's08-late-provider', 't02-d1')
    const base = await mcpCall(tools, { tool: 'write', content: 'S08-LATE-PROVIDER-BASE' })
    expect(base.status).toBe(200)
    const forwarded = value.upstream.calls.length
    const entered = signalSessionMcpConfig(value)
    const raw = startDelayedRawCall(tools, {
      tool: 'write',
      content: 'S08-LATE-PROVIDER-STALE'
    })
    await entered
    value.bots[0]!.externalMemory!.providerId = 'fake-mem-alt'
    raw.sendBody()
    expect((await raw.response).status).toBe(401)
    expect(value.upstream.calls.length).toBe(forwarded)
    expect(
      (value.upstream.banks.get('bank-bot-a') ?? []).some(
        (entry) => entry.content === 'S08-LATE-PROVIDER-STALE'
      )
    ).toBe(false)
  })

  it('S08/T02-AC02 rejects a structured worker write paused after validation when project authorization is removed before its body arrives, with zero forward', async () => {
    const value = await harness()
    seedT02Dispatches(value)
    const tools = await bindT02Structured(value, 's08-late-project', 't02-d1')
    expect((await mcpCall(tools, { tool: 'write', content: 'S08-LATE-PROJECT-BASE' })).status).toBe(
      200
    )
    const forwarded = value.upstream.calls.length
    const entered = signalSessionMcpConfig(value)
    const raw = startDelayedRawCall(tools, {
      tool: 'write',
      content: 'S08-LATE-PROJECT-STALE'
    })
    await entered
    value.bots[0]!.projectId = undefined
    value.bots[0]!.externalMemory!.linkedProjectKeys = []
    raw.sendBody()
    expect((await raw.response).status).toBe(401)
    expect(value.upstream.calls.length).toBe(forwarded)
    expect(
      (value.upstream.banks.get('bank-bot-a') ?? []).some(
        (entry) => entry.content === 'S08-LATE-PROJECT-STALE'
      )
    ).toBe(false)
  })

  it('S08/T02-AC01 rejects old same-worktree D1 tools once D2 is bound and refuses forged D2 identity on the current tools with zero forward', async () => {
    const value = await harness()
    seedT02Dispatches(value)
    const sessionId = 's08-late-old-tools'
    const toolsD1 = await bindT02Structured(value, sessionId, 't02-d1')
    expect((await mcpCall(toolsD1, { tool: 'write', content: 'S08-OLD-D1-BASE' })).status).toBe(200)
    const toolsD2 = await bindT02Structured(value, sessionId, 't02-d2')
    expect((await mcpCall(toolsD2, { tool: 'write', content: 'S08-NEW-D2-BASE' })).status).toBe(200)
    const d2Call = value.upstream.calls.at(-1)!
    expect(d2Call.scope).toMatchObject({
      botId: 'bot-a',
      worktreeId: 'W1',
      runId: 'run-t02-r1',
      dispatchId: 't02-d2',
      caller: { kind: 'worker', id: sessionId }
    })
    const forwarded = value.upstream.calls.length
    expect((await mcpCall(toolsD1, { tool: 'write', content: 'S08-OLD-D1-STALE' })).status).toBe(
      401
    )
    expect(value.upstream.calls.length).toBe(forwarded)
    expect(
      (await mcpCall(toolsD2, { tool: 'write', content: 'S08-FORGED-ARG', dispatchId: 't02-d1' }))
        .status
    ).toBe(403)
    expect(
      (
        await mcpCall(
          toolsD2,
          { tool: 'write', content: 'S08-FORGED-HEADER' },
          {
            'x-orca-memory-dispatch-id': 't02-d1',
            'x-orca-memory-run-id': 'run-t02-r1'
          }
        )
      ).status
    ).toBe(403)
    expect(value.upstream.calls.length).toBe(forwarded)
    expect(
      (value.upstream.banks.get('bank-bot-a') ?? []).some((entry) =>
        ['S08-OLD-D1-STALE', 'S08-FORGED-ARG', 'S08-FORGED-HEADER'].includes(entry.content)
      )
    ).toBe(false)
  })
}
