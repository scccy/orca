import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { adoptTerminalWorkerMemory } from '../runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import { setupHarness } from './worker-memory-test-harness'
import {
  cleanupWorkerMemoryTestResources,
  mcpCall,
  resolveAuth,
  toRpcBody
} from './worker-memory-test-support'

afterEach(cleanupWorkerMemoryTestResources)

type Harness = Awaited<ReturnType<typeof setupHarness>>

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

async function createTerminalChannel(h: Harness, handle: string, sessionId: string) {
  const binding = await h.service.bindWorkerMemory({
    sessionId,
    dispatchId: 'dispatch-a',
    botId: 'bot-a',
    kind: 'terminal',
    agent: 'codex',
    worktreeId: h.sharedDir,
    terminalHandle: handle,
    launchDirectory: h.sharedDir
  })
  const tools = await h.service.resolveWorkerMemoryTools({
    binding,
    provider: 'codex',
    workspaceId: h.sharedDir,
    launchDirectory: h.sharedDir
  })
  h.setIncarnation(handle)
  h.service.activateWorkerTerminalMemoryChannel(handle)
  const channel = h.service.getActiveWorkerTerminalMemoryChannel(handle)
  if (!channel) {
    throw new Error('Expected an active terminal memory channel')
  }
  return { binding, tools, channel }
}

async function adoptSameBot(h: Harness, handle: string): Promise<string | undefined> {
  return adoptTerminalWorkerMemory({
    runtime: { memoryProviders: h.service },
    dispatchId: 'dispatch-a2',
    worktreeId: h.sharedDir,
    terminalHandle: handle,
    agent: 'codex'
  })
}

function pauseNextSessionMcpConfig(h: Harness) {
  const original = h.provider.getSessionMcpConfig
  if (!original) {
    throw new Error('Fake provider is missing getSessionMcpConfig')
  }
  const entered = deferred()
  const gate = deferred()
  let first = true
  h.provider.getSessionMcpConfig = async (ctx, auth) => {
    if (first) {
      first = false
      entered.resolve()
      await gate.promise
    }
    return original(ctx, auth)
  }
  return { entered: entered.promise, release: () => gate.resolve() }
}

function signalSessionMcpConfig(h: Harness): Promise<void> {
  const original = h.provider.getSessionMcpConfig
  if (!original) {
    throw new Error('Fake provider is missing getSessionMcpConfig')
  }
  const entered = deferred()
  h.provider.getSessionMcpConfig = async (ctx, auth) => {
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
  return {
    response,
    sendBody: () => {
      sendBody?.()
    }
  }
}

describe('terminal memory channel validation concurrency', () => {
  it('rejects a request paused in validation after dispatch release and allows same-Bot continuation', async () => {
    const h = await setupHarness()
    try {
      const handle = `term-release-paused-${randomUUID()}`
      const { tools, channel } = await createTerminalChannel(
        h,
        handle,
        `terminal-worker:dispatch-a:${randomUUID()}`
      )
      const callsBefore = h.upstream.calls.length
      const gate = pauseNextSessionMcpConfig(h)
      const pending = mcpCall(tools, { tool: 'recall', query: 'RELEASE-PAUSED-TOPIC' })
      await gate.entered
      await h.service.releaseWorkerMemoryDispatch('dispatch-a', 'worker_released')
      gate.release()
      expect((await pending).status).toBe(403)
      expect(h.upstream.calls.length).toBe(callsBefore)
      expect(h.service.getActiveWorkerTerminalMemoryChannel(handle)?.id).toBe(channel.id)
      expect(h.service.workerTerminalChannels.get(channel.id)?.active).toBe(true)
      expect(h.service.workerTerminalChannels.get(channel.id)?.revokedReason).toBeUndefined()

      expect(await adoptSameBot(h, handle)).toBeUndefined()
      expect(
        (await mcpCall(tools, { tool: 'write', content: 'AFTER-RELEASE-CONTINUATION' })).status
      ).toBe(200)
      expect(
        (await mcpCall(tools, { tool: 'recall', query: 'AFTER-RELEASE-CONTINUATION' })).json.items
      ).toEqual([expect.objectContaining({ content: 'AFTER-RELEASE-CONTINUATION' })])
      const active = h.service.workerBindings
        .listActive()
        .find((entry) => entry.terminalHandle === handle)
      expect(active).toMatchObject({ dispatchId: 'dispatch-a2', botId: 'bot-a' })
      expect(h.upstream.calls.at(-1)).toMatchObject({ sessionId: active?.sessionId })
    } finally {
      await h.cleanup()
    }
  })

  it('rejects a request paused in validation across same-Bot redispatch without revoking the continued channel', async () => {
    const h = await setupHarness()
    try {
      const handle = `term-redispatch-paused-${randomUUID()}`
      const { tools, channel } = await createTerminalChannel(
        h,
        handle,
        `terminal-worker:dispatch-a:${randomUUID()}`
      )
      const callsBefore = h.upstream.calls.length
      const gate = pauseNextSessionMcpConfig(h)
      const marker = `STALE-REDISPATCH-${randomUUID()}`
      const pending = mcpCall(tools, { tool: 'write', content: marker })
      await gate.entered
      expect(await adoptSameBot(h, handle)).toBeUndefined()
      gate.release()
      expect((await pending).status).toBe(401)
      expect(h.upstream.calls.length).toBe(callsBefore)
      expect(
        (h.upstream.banks.get('bank-bot-a') ?? []).some((entry) => entry.content === marker)
      ).toBe(false)
      const retained = h.service.workerTerminalChannels.get(channel.id)
      expect(retained).toMatchObject({ active: true })
      expect(retained?.revokedReason).toBeUndefined()
      expect(retained?.audit.map((entry) => entry.event)).toEqual(['created', 'continued'])
      expect(h.service.getActiveWorkerTerminalMemoryChannel(handle)?.id).toBe(channel.id)
      expect(
        (await mcpCall(tools, { tool: 'write', content: 'AFTER-REDISPATCH-CONTINUATION' })).status
      ).toBe(200)
      const active = h.service.workerBindings
        .listActive()
        .find((entry) => entry.terminalHandle === handle)
      expect(h.upstream.calls.at(-1)).toMatchObject({ sessionId: active?.sessionId })
    } finally {
      await h.cleanup()
    }
  })

  it('rejects a request paused in validation after a process change without upgrading the process', async () => {
    const h = await setupHarness()
    try {
      const handle = `term-process-paused-${randomUUID()}`
      const sessionId = `terminal-worker:dispatch-a:${randomUUID()}`
      const { binding, tools, channel } = await createTerminalChannel(h, handle, sessionId)
      const initialIncarnation = channel.processIncarnation
      const callsBefore = h.upstream.calls.length
      const gate = pauseNextSessionMcpConfig(h)
      const pending = mcpCall(tools, { tool: 'recall', query: 'PROCESS-PAUSED-TOPIC' })
      await gate.entered
      const changedIncarnation = `pty-${handle}:inc-2`
      h.setIncarnation(handle, changedIncarnation)
      h.service.activateWorkerTerminalMemoryChannel(handle)
      expect(h.service.workerTerminalChannels.get(channel.id)?.processIncarnation).toBe(
        initialIncarnation
      )
      gate.release()
      expect((await pending).status).toBe(401)
      expect(h.upstream.calls.length).toBe(callsBefore)
      const revoked = h.service.workerTerminalChannels.get(channel.id)
      expect(revoked).toMatchObject({ active: false, revokedReason: 'terminal_process_changed' })
      expect(h.service.getActiveWorkerTerminalMemoryChannel(handle)).toBeUndefined()

      const freshTools = await h.service.resolveWorkerMemoryTools({
        binding,
        provider: 'codex',
        workspaceId: h.sharedDir,
        launchDirectory: h.sharedDir
      })
      const freshChannel = h.service.getActiveWorkerTerminalMemoryChannel(handle)
      expect(freshChannel?.id).not.toBe(channel.id)
      expect(freshChannel?.processIncarnation).toBe(changedIncarnation)
      expect(
        (await mcpCall(freshTools, { tool: 'write', content: 'AFTER-PROCESS-CHANGE' })).status
      ).toBe(200)
    } finally {
      await h.cleanup()
    }
  })

  it('re-checks the bound channel synchronously after the request body arrives before forwarding', async () => {
    const h = await setupHarness()
    try {
      const handle = `term-forward-check-${randomUUID()}`
      const { tools, channel } = await createTerminalChannel(
        h,
        handle,
        `terminal-worker:dispatch-a:${randomUUID()}`
      )
      const callsBefore = h.upstream.calls.length
      const marker = `FORWARD-CHECK-${randomUUID()}`
      const entered = signalSessionMcpConfig(h)
      const raw = startDelayedRawCall(tools, { tool: 'write', content: marker })
      await entered
      await new Promise(setImmediate)
      h.setIncarnation(handle, `pty-${handle}:inc-2`)
      raw.sendBody()
      expect((await raw.response).status).toBe(404)
      expect(h.upstream.calls.length).toBe(callsBefore)
      expect(
        (h.upstream.banks.get('bank-bot-a') ?? []).some((entry) => entry.content === marker)
      ).toBe(false)
      expect(h.service.workerTerminalChannels.get(channel.id)?.revokedReason).toBe(
        'terminal_process_changed'
      )
    } finally {
      await h.cleanup()
    }
  })

  it('does not retain provider secrets in terminal channel state or audit after revocation', async () => {
    const h = await setupHarness()
    try {
      const handle = `term-credential-retention-${randomUUID()}`
      const { channel } = await createTerminalChannel(
        h,
        handle,
        `terminal-worker:dispatch-a:${randomUUID()}`
      )
      h.service.revokeWorkerTerminalMemoryChannelByHandle(handle, 'terminal_closed')
      const retained = h.service.workerTerminalChannels.get(channel.id)
      if (!retained) {
        throw new Error('Expected a retained revoked terminal channel')
      }
      expect(retained.active).toBe(false)
      expect(retained.audit.map((entry) => entry.event)).toContain('revoked')
      const serialized = JSON.stringify(retained)
      expect(serialized).not.toContain('bot-key-bot-a-secret')
      expect(serialized).not.toContain('x-fake-key')
      expect(serialized).not.toContain('authorization')
      expect(JSON.stringify(retained.audit)).not.toContain('bot-key-bot-a-secret')
      expect('upstream' in retained).toBe(false)
    } finally {
      await h.cleanup()
    }
  })

  it('S08/T02-AC02 serves same-Bot continuation with the permission intersection, rejects late requests without revoking the continued grant, and closes the channel on cross-Bot takeover and revocation', async () => {
    const h = await setupHarness()
    try {
      const handle = `term-s08-ac02-${randomUUID()}`
      const { tools, channel } = await createTerminalChannel(
        h,
        handle,
        `terminal-worker:dispatch-a:${randomUUID()}`
      )
      const callsBefore = h.upstream.calls.length
      const gate = pauseNextSessionMcpConfig(h)
      const marker = `S08-AC02-LATE-${randomUUID()}`
      const pending = mcpCall(tools, { tool: 'write', content: marker })
      await gate.entered
      expect(await adoptSameBot(h, handle)).toBeUndefined()
      gate.release()
      expect((await pending).status).toBe(401)
      expect(h.upstream.calls.length).toBe(callsBefore)
      expect(
        (h.upstream.banks.get('bank-bot-a') ?? []).some((entry) => entry.content === marker)
      ).toBe(false)
      const retained = h.service.workerTerminalChannels.get(channel.id)
      expect(retained).toMatchObject({ active: true })
      expect(retained?.revokedReason).toBeUndefined()
      expect(retained?.audit.map((entry) => entry.event)).toEqual(['created', 'continued'])

      const activeBinding = h.service.workerBindings
        .listActive()
        .find((entry) => entry.terminalHandle === handle)!
      expect(activeBinding.dispatchId).toBe('dispatch-a2')
      expect((await mcpCall(tools, { tool: 'write', content: 'S08-AC02-NEW' })).status).toBe(200)
      const newCall = h.upstream.calls.at(-1)!
      expect(newCall.scope).toMatchObject({
        botId: 'bot-a',
        worktreeId: h.sharedDir,
        runId: 'run-a',
        dispatchId: 'dispatch-a2',
        caller: { kind: 'worker', id: activeBinding.sessionId }
      })

      const projectKey = (await h.service.scopeResolver.resolveProjectKeyForDirectory(h.sharedDir))
        .projectKey
      h.bots[0]!.externalMemory!.linkedProjectKeys = [projectKey]
      h.bots[0]!.projectId = undefined
      expect((await mcpCall(tools, { tool: 'recall', query: 'S08-AC02-NEW' })).status).toBe(200)
      const recallCall = h.upstream.calls.at(-1)!
      expect(recallCall.scope.permissions).toEqual({
        botPrivate: 'none',
        botProject: 'none',
        projectShared: 'ro',
        sessionScratch: 'rw'
      })
      const callsBeforeDenied = h.upstream.calls.length
      expect((await mcpCall(tools, { tool: 'write', content: 'S08-AC02-NARROWED' })).status).toBe(
        403
      )
      expect(h.upstream.calls.length).toBe(callsBeforeDenied)

      const warning = await adoptTerminalWorkerMemory({
        runtime: { memoryProviders: h.service },
        dispatchId: 'dispatch-b',
        worktreeId: h.sharedDir,
        terminalHandle: handle,
        agent: 'codex'
      })
      expect(warning).toContain('adopted_process_cross_bot_memory_revoked')
      expect(h.service.workerTerminalChannels.get(channel.id)).toMatchObject({
        active: false,
        revokedReason: 'cross_bot_takeover'
      })
      expect((await mcpCall(tools, { tool: 'recall', query: 'S08-AC02-NEW' })).status).toBe(401)

      const handle2 = `term-s08-ac02-revoke-${randomUUID()}`
      const revocable = await createTerminalChannel(
        h,
        handle2,
        `terminal-worker:dispatch-a:${randomUUID()}`
      )
      await h.service.revokeWorkerMemoryBot('bot-a', 'bot_revoked')
      expect(h.service.getActiveWorkerTerminalMemoryChannel(handle2)).toBeUndefined()
      expect(
        (await mcpCall(revocable.tools, { tool: 'recall', query: 'S08-AC02-NEW' })).status
      ).toBe(401)
    } finally {
      await h.cleanup()
    }
  })

  it('S08/T02-AC02 denies a terminal write paused after validation when project authorization narrows or the Provider switches before its body arrives, with zero forward', async () => {
    const h = await setupHarness()
    try {
      const projectKey = (await h.service.scopeResolver.resolveProjectKeyForDirectory(h.sharedDir))
        .projectKey
      const handle = `term-s08-late-${randomUUID()}`
      const { tools, channel } = await createTerminalChannel(
        h,
        handle,
        `terminal-worker:dispatch-a:${randomUUID()}`
      )
      expect((await mcpCall(tools, { tool: 'write', content: 'S08-TERM-LATE-BASE' })).status).toBe(
        200
      )
      const forwarded = h.upstream.calls.length
      const entered = signalSessionMcpConfig(h)
      const raw = startDelayedRawCall(tools, {
        tool: 'write',
        content: 'S08-TERM-LATE-NARROWED'
      })
      await entered
      h.bots[0]!.externalMemory!.linkedProjectKeys = [projectKey]
      h.bots[0]!.projectId = undefined
      raw.sendBody()
      expect((await raw.response).status).toBe(403)
      expect(h.upstream.calls.length).toBe(forwarded)
      expect(
        (h.upstream.banks.get('bank-bot-a') ?? []).some(
          (entry) => entry.content === 'S08-TERM-LATE-NARROWED'
        )
      ).toBe(false)
      expect(h.service.workerTerminalChannels.get(channel.id)).toMatchObject({ active: true })
      expect((await mcpCall(tools, { tool: 'recall', query: 'S08-TERM-LATE-BASE' })).status).toBe(
        200
      )
      expect(h.upstream.calls.at(-1)!.scope.permissions).toEqual({
        botPrivate: 'none',
        botProject: 'none',
        projectShared: 'ro',
        sessionScratch: 'rw'
      })
      const forwardedNarrowed = h.upstream.calls.length
      const enteredSwitch = signalSessionMcpConfig(h)
      const rawSwitch = startDelayedRawCall(tools, {
        tool: 'recall',
        query: 'S08-TERM-LATE-BASE'
      })
      await enteredSwitch
      h.bots[0]!.externalMemory!.providerId = 'fake-mem-alt'
      rawSwitch.sendBody()
      expect((await rawSwitch.response).status).toBe(404)
      expect(h.upstream.calls.length).toBe(forwardedNarrowed)
      expect(h.service.workerTerminalChannels.get(channel.id)).toMatchObject({
        active: false,
        revokedReason: 'provider_changed'
      })
    } finally {
      await h.cleanup()
    }
  })
})
