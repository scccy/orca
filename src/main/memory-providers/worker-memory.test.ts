import { afterEach, describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { setupHarness } from './worker-memory-test-harness'
import {
  assistantMessage,
  firstServerUrl,
  mcpCall,
  resolveAuth,
  userMessage
} from './worker-memory-test-support'

type Harness = Awaited<ReturnType<typeof setupHarness>>

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

async function harness(options?: Parameters<typeof setupHarness>[0]): Promise<Harness> {
  const value = await setupHarness(options)
  cleanups.push(value.cleanup)
  return value
}

async function bind(
  value: Harness,
  input: { agent: 'codex' | 'dsh'; dispatchId?: string; sessionId?: string; botId?: string }
) {
  const botId = input.botId ?? value.service.resolveDispatchBotId(input.dispatchId ?? 'dispatch-a')
  const sessionId = input.sessionId ?? `worker-${input.agent}-session`
  const binding = await value.service.bindWorkerMemory({
    sessionId,
    dispatchId: input.dispatchId ?? 'dispatch-a',
    botId,
    kind: 'structured',
    agent: input.agent,
    worktreeId: value.sharedDir,
    launchDirectory: value.sharedDir
  })
  const tools = await value.service.resolveWorkerMemoryTools({
    binding,
    provider: input.agent,
    workspaceId: value.sharedDir,
    launchDirectory: value.sharedDir
  })
  return { botId, sessionId, binding, tools }
}

describe('structured worker memory', () => {
  it('recalls mid-run, writes before task end, and is found from a fresh topic-only bot session', async () => {
    const value = await harness()
    value.upstream.banks.set('bank-bot-a', [
      {
        content: 'known-alpha-solution from historical run',
        source: 'https://memory.example/bank-bot-a/1'
      },
      {
        content: 'known-beta-solution from historical run',
        source: 'https://memory.example/bank-bot-b/1'
      }
    ])
    value.upstream.banks.set('bank-bot-b', [
      {
        content: 'known-beta-solution from historical run',
        source: 'https://memory.example/bank-bot-b/1'
      }
    ])
    expect(value.service.resolveDispatchBotId('dispatch-a')).toBe('bot-a')
    expect(value.service.resolveDispatchBotId('dispatch-b')).toBe('bot-b')
    expect(value.service.resolveDispatchBotId('dispatch-worker-creator')).toBeNull()
    expect(value.service.resolveDispatchBotId('dispatch-user-creator')).toBeNull()
    expect(value.service.resolveDispatchBotId('missing-dispatch')).toBeNull()

    for (const agent of ['codex', 'dsh'] as const) {
      const worker = await bind(value, { agent })
      expect(worker.botId).toBe('bot-a')
      expect(firstServerUrl(worker.tools)).toContain('/memory-mcp/fake-mem/mcp')
      expect(worker.tools.env[Object.keys(worker.tools.env)[0] ?? '']).toBeTruthy()

      const recalled = await mcpCall(worker.tools, { tool: 'recall', query: 'known-alpha' })
      expect(recalled.status).toBe(200)
      const recalledItems = recalled.json.items
      expect(Array.isArray(recalledItems)).toBe(true)
      const recalledText = JSON.stringify(recalledItems)
      expect(recalledText).toContain('known-alpha-solution')
      expect(recalledText).not.toContain('known-beta-solution')

      const marker = `written-before-end-${agent}-topic`
      const written = await mcpCall(worker.tools, {
        tool: 'write',
        content: `Remember ${marker}`
      })
      expect(written.status).toBe(200)
      expect(written.json.ok).toBe(true)
      expect(String(written.json.source)).toContain('https://memory.example/bank-bot-a/')

      const beforeEnd = await mcpCall(worker.tools, { tool: 'recall', query: marker })
      expect(JSON.stringify(beforeEnd.json.items)).toContain(marker)
      expect(value.state.directRecall).toBe(0)
      expect(value.state.directWrite).toBe(0)
      expect(value.state.beforeTurn).toEqual([])
      expect(value.state.afterTurn).toEqual([])

      await value.service.endSessionMemory(worker.sessionId, {
        workspaceId: value.sharedDir,
        launchDirectory: value.sharedDir
      })
      const afterEnd = await mcpCall(worker.tools, { tool: 'recall', query: marker })
      expect(afterEnd.status).toBe(401)

      const fresh = await value.service.coordinator.resolveSessionMemoryTools(
        {
          sessionId: `fresh-${agent}-chat-session`,
          provider: 'codex',
          location: { workspaceId: folderWorkspaceKey('ws-alpha') }
        },
        value.botHome(value.bots[0]!),
        SessionMcpTools.none,
        { sessionRole: 'bot-chat' }
      )
      const freshRecall = await mcpCall(fresh, { tool: 'recall', query: marker })
      expect(freshRecall.status).toBe(200)
      expect(JSON.stringify(freshRecall.json.items)).toContain(marker)
      expect(JSON.stringify(freshRecall.json.items)).toContain('https://memory.example/bank-bot-a/')
    }

    const beta = await bind(value, {
      agent: 'codex',
      dispatchId: 'dispatch-b',
      sessionId: 'worker-beta-session'
    })
    expect(beta.botId).toBe('bot-b')
    const betaRecall = await mcpCall(beta.tools, { tool: 'recall', query: 'written-before-end' })
    expect(betaRecall.status).toBe(200)
    expect(JSON.stringify(betaRecall.json.items)).not.toContain('written-before-end')
    const betaKnown = await mcpCall(beta.tools, { tool: 'recall', query: 'known-beta' })
    expect(JSON.stringify(betaKnown.json.items)).toContain('known-beta-solution')
    expect(value.state.starts.filter((entry) => entry.sessionId === beta.sessionId)).toHaveLength(1)
    expect(value.state.ends.some((entry) => entry.sessionId === beta.sessionId)).toBe(false)
  })

  it('drains an in-flight turn retain before revoking worker memory access', async () => {
    const value = await harness()
    await bind(value, { agent: 'codex', sessionId: 'worker-drain-session' })

    let entered: () => void = () => undefined
    let release: () => void = () => undefined
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve
    })
    const originalAfterTurn = value.provider.afterTurn
    value.provider.afterTurn = async (input) => {
      entered()
      await new Promise<void>((resolve) => {
        release = resolve
      })
      if (originalAfterTurn) {
        await originalAfterTurn(input)
      }
    }

    const retain = value.service.coordinator.afterTurnRetain({
      sessionId: 'worker-drain-session',
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir,
      turnId: 'turn-drain',
      messages: [{ role: 'user', text: 'remember before release' }]
    })
    await enteredPromise

    let releaseSettled = false
    const releasePromise = value.service
      .releaseWorkerMemorySession('worker-drain-session', { reason: 'test' })
      .then(() => {
        releaseSettled = true
      })
    await Promise.resolve()
    expect(releaseSettled).toBe(false)

    release()
    await retain
    await releasePromise
    expect(value.state.afterTurn).toContainEqual({
      botId: 'bot-a',
      turnId: 'turn-drain',
      messages: 1
    })
  })

  it('uses trusted dispatch identity and rejects spoofing, overrides, expiry, and revocation', async () => {
    const value = await harness()
    value.upstream.banks.set('bank-bot-a', [
      { content: 'alpha-secret-marker', source: 'https://memory.example/bank-bot-a/1' }
    ])
    await expect(
      value.service.bindWorkerMemory({
        sessionId: 'worker-mismatch',
        dispatchId: 'dispatch-a',
        botId: 'bot-b',
        kind: 'structured',
        agent: 'codex',
        worktreeId: value.sharedDir,
        launchDirectory: value.sharedDir
      })
    ).rejects.toThrow('Worker memory binding bot does not match trusted dispatch identity')

    const worker = await bind(value, { agent: 'codex', sessionId: 'worker-security-session' })
    const callsBeforeSpoof = value.upstream.calls.length
    const spoofed = await mcpCall(
      worker.tools,
      { tool: 'recall', query: 'alpha-secret-marker' },
      {
        'x-orca-memory-bot-id': 'bot-b',
        'x-orca-memory-session-role': 'bot-chat',
        'x-orca-memory-scope': JSON.stringify({
          botId: 'bot-b',
          permissions: { botPrivate: 'rw' }
        }),
        'x-fake-bank': 'bank-bot-b',
        'x-fake-key': 'bot-key-bot-b-secret'
      }
    )
    expect(spoofed.status).toBe(403)
    expect(value.upstream.calls.length).toBe(callsBeforeSpoof)
    const legal = await mcpCall(worker.tools, { tool: 'recall', query: 'alpha-secret-marker' })
    expect(legal.status).toBe(200)
    expect(JSON.stringify(legal.json.items)).toContain('alpha-secret-marker')
    const trustedCall = value.upstream.calls.at(-1)!
    expect(trustedCall.botId).toBe('bot-a')
    expect(trustedCall.role).toBe('worker-dispatch')
    expect(trustedCall.bank).toBe('bank-bot-a')
    expect(trustedCall.key).toBe('bot-key-bot-a-secret')
    expect(trustedCall.scope.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'rw',
      projectShared: 'ro',
      sessionScratch: 'rw'
    })

    const callsBefore = value.upstream.calls.length
    const override = await mcpCall(worker.tools, {
      tool: 'recall',
      query: 'alpha-secret-marker',
      botId: 'bot-b'
    })
    expect(override.status).toBe(403)
    const unknown = await mcpCall(worker.tools, { tool: 'mystery', query: 'alpha' })
    expect(unknown.status).toBe(403)
    const missingParams = await mcpCall(worker.tools, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call'
    })
    expect(missingParams.status).toBe(400)
    expect(value.upstream.calls.length).toBe(callsBefore)

    const wrongProvider = await mcpCall(
      worker.tools,
      { tool: 'recall', query: 'alpha-secret-marker' },
      {},
      firstServerUrl(worker.tools).replace('/fake-mem/', '/other-mem/')
    )
    expect(wrongProvider.status).toBe(403)

    const firstServer = worker.tools.servers[0]
    const authHeader =
      firstServer && 'headers' in firstServer ? firstServer.headers?.authorization : undefined
    expect(authHeader).toBeDefined()
    const authToken = resolveAuth(worker.tools, authHeader ?? '')
    const resolvedWorker = await value.service.coordinator.resolveSessionScope({
      sessionId: worker.sessionId,
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir,
      sessionRole: 'worker-dispatch'
    })
    expect(resolvedWorker).not.toBeNull()
    const expiredGrant = await value.relay.grantMemoryScope({
      owner: 'bot-a',
      providerId: 'fake-mem',
      scopeCtx: resolvedWorker!.ctx,
      upstream: {
        transport: 'http',
        url: value.upstream.url,
        headers: { authorization: 'Bearer bot-key-bot-a-secret' }
      },
      ttlMs: -1
    })
    const expiredResponse = await fetch(expiredGrant.mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${expiredGrant.token}`
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    })
    expect(expiredResponse.status).toBe(401)
    expect(authToken).not.toBe(expiredGrant.token)

    const beta = await bind(value, {
      agent: 'codex',
      dispatchId: 'dispatch-b',
      sessionId: 'worker-beta-legal'
    })
    await value.service.endSessionMemory(worker.sessionId, {
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir
    })
    expect((await mcpCall(worker.tools, { tool: 'recall', query: 'alpha' })).status).toBe(401)
    expect((await mcpCall(beta.tools, { tool: 'recall', query: 'known-beta' })).status).toBe(200)

    const redispatched = await bind(value, {
      agent: 'codex',
      sessionId: 'worker-redispatch-session',
      dispatchId: 'dispatch-a'
    })
    expect((await mcpCall(redispatched.tools, { tool: 'recall', query: 'alpha' })).status).toBe(200)
    const second = await value.service.bindWorkerMemory({
      sessionId: 'worker-redispatch-session',
      dispatchId: 'dispatch-a2',
      botId: value.service.resolveDispatchBotId('dispatch-a2'),
      kind: 'structured',
      agent: 'codex',
      worktreeId: value.sharedDir,
      launchDirectory: value.sharedDir
    })
    expect(second.dispatchId).toBe('dispatch-a2')
    await value.service.releaseWorkerMemoryDispatch('dispatch-a2', 'released')
    expect((await mcpCall(redispatched.tools, { tool: 'recall', query: 'alpha' })).status).toBe(401)
    expect((await mcpCall(beta.tools, { tool: 'recall', query: 'known-beta' })).status).toBe(200)

    await value.service.revokeWorkerMemoryBot('bot-b', 'bot_revoked')
    expect((await mcpCall(beta.tools, { tool: 'recall', query: 'beta' })).status).toBe(401)

    const legalA = await bind(value, { agent: 'codex', sessionId: 'worker-a-legal' })
    value.bots[0]!.externalMemory = { ...value.bots[0]!.externalMemory!, on: false }
    expect((await mcpCall(legalA.tools, { tool: 'recall', query: 'alpha' })).status).toBe(401)
    value.bots[0]!.externalMemory = { ...value.bots[0]!.externalMemory!, on: true }
  })

  it('lets plugin policy decide auto hooks while active tools keep working', async () => {
    const value = await harness()
    const worker = await bind(value, { agent: 'codex', sessionId: 'worker-lifecycle-session' })
    const lifecycleInput = {
      sessionId: worker.sessionId,
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir,
      sessionRole: 'worker-dispatch' as const
    }
    await value.service.coordinator.notifySessionLifecycle('start', lifecycleInput)
    await value.service.resolveWorkerMemoryTools({
      binding: worker.binding,
      provider: 'codex',
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir
    })
    expect(value.state.starts.filter((item) => item.sessionId === worker.sessionId)).toHaveLength(1)

    const assistant = await value.service.coordinator.beforeTurnRecall({
      ...lifecycleInput,
      message: assistantMessage('hello')
    })
    expect(assistant).toBeNull()
    const injected = await value.service.coordinator.beforeTurnRecall({
      ...lifecycleInput,
      message: userMessage('Find the prior solution')
    })
    expect(injected).toContain('auto-inject:bot-a')
    expect(value.state.beforeTurn).toEqual(['bot-a'])

    const turnMessages = [
      { role: 'user' as const, text: 'done' },
      { role: 'assistant' as const, text: 'recorded' }
    ]
    await value.service.coordinator.afterTurnRetain({
      ...lifecycleInput,
      turnId: 'turn-1',
      messages: turnMessages
    })
    await value.service.coordinator.afterTurnRetain({
      ...lifecycleInput,
      turnId: 'turn-1',
      messages: turnMessages
    })
    expect(value.state.afterTurn).toHaveLength(1)
    await value.service.coordinator.afterTurnRetain({
      ...lifecycleInput,
      turnId: 'turn-2',
      messages: turnMessages
    })
    expect(value.state.afterTurn).toHaveLength(2)

    value.state.failBeforeTurn = true
    expect(
      await value.service.coordinator.beforeTurnRecall({
        ...lifecycleInput,
        message: userMessage('hook fails')
      })
    ).toBeNull()
    value.state.failBeforeTurn = false
    value.state.failAfterTurn = true
    await expect(
      value.service.coordinator.afterTurnRetain({
        ...lifecycleInput,
        turnId: 'turn-3',
        messages: turnMessages
      })
    ).resolves.toBeUndefined()
    value.state.failAfterTurn = false
    expect(
      (await mcpCall(worker.tools, { tool: 'write', content: 'active-still-works' })).status
    ).toBe(200)

    await value.service.endSessionMemory(worker.sessionId, {
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir
    })
    await value.service.endSessionMemory(worker.sessionId, {
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir
    })
    expect(value.state.ends.filter((item) => item.sessionId === worker.sessionId)).toHaveLength(1)

    const manualHarness = await harness()
    manualHarness.bots[0]!.externalMemory = {
      ...manualHarness.bots[0]!.externalMemory!,
      autoInjectMode: 'manual'
    }
    const manual = await bind(manualHarness, {
      agent: 'codex',
      sessionId: 'worker-manual-session'
    })
    const manualRecall = await manualHarness.service.coordinator.beforeTurnRecall({
      sessionId: manual.sessionId,
      workspaceId: manualHarness.sharedDir,
      launchDirectory: manualHarness.sharedDir,
      sessionRole: 'worker-dispatch',
      message: userMessage('manual mode')
    })
    expect(manualRecall).toBeNull()
    expect(
      (await mcpCall(manual.tools, { tool: 'write', content: 'manual-active-write' })).status
    ).toBe(200)

    const offHarness = await harness({
      capabilities: { autoInject: false, autoRetain: false }
    })
    const off = await bind(offHarness, {
      agent: 'codex',
      sessionId: 'worker-auto-off-session'
    })
    const offInput = {
      sessionId: off.sessionId,
      workspaceId: offHarness.sharedDir,
      launchDirectory: offHarness.sharedDir,
      sessionRole: 'worker-dispatch' as const
    }
    expect(
      await offHarness.service.coordinator.beforeTurnRecall({
        ...offInput,
        message: userMessage('no automatic recall')
      })
    ).toBeNull()
    await offHarness.service.coordinator.afterTurnRetain({
      ...offInput,
      turnId: 'off-turn',
      messages: turnMessages
    })
    expect(offHarness.state.beforeTurn).toEqual([])
    expect(offHarness.state.afterTurn).toEqual([])
    expect(
      (await mcpCall(off.tools, { tool: 'write', content: 'auto-off-active-write' })).status
    ).toBe(200)
    expect(
      JSON.stringify(
        (await mcpCall(off.tools, { tool: 'recall', query: 'auto-off-active-write' })).json.items
      )
    ).toContain('auto-off-active-write')
  })
})

describe('ordinary worktree session memory scope', () => {
  it('relays a percent-encoded branch for non-ASCII branch names with slashes', async () => {
    const branch = 'feat/中文分支'
    const worktreeId = 'repo-a::/tmp/orca-wt-cn'
    const value = await harness({
      getWorktreeMeta: (workspaceId) =>
        workspaceId === worktreeId
          ? { botOwner: { installationId: 'install-1', botId: 'bot-a', how: 'created' } }
          : undefined,
      getWorktreeGitInfo: (workspaceId) =>
        workspaceId === worktreeId ? { isMainWorktree: false, branch } : undefined
    })
    const record = {
      sessionId: 'chat-bot-a',
      provider: 'codex',
      location: { workspaceId: worktreeId }
    }
    const tools = await value.service.coordinator.resolveSessionMemoryTools(
      record,
      value.sharedDir,
      SessionMcpTools.none,
      { sessionRole: 'bot-chat' }
    )
    expect((await mcpCall(tools, { tool: 'recall', query: 'branch-scope' })).status).toBe(200)
    const call = value.upstream.calls.at(-1)
    expect(call?.scope).toMatchObject({ worktreeId, isMainWorktree: false, branch })
    expect(call?.headers['x-orca-memory-branch']).toBe(encodeURIComponent(branch))
    expect(call?.headers['x-orca-memory-is-main-worktree']).toBe('false')
  })
})
