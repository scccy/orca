import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MemoryMcpToolOperation } from '../../shared/memory-providers/memory-provider-schemas'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { mergeSessionMemoryTools } from './memory-session-wiring'
import { setupHarness } from './worker-memory-test-harness'
import { firstServerUrl, mcpCall, userMessage } from './worker-memory-test-support'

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
  input: { agent: 'codex' | 'dsh'; dispatchId?: string; sessionId?: string }
) {
  const dispatchId = input.dispatchId ?? 'dispatch-a'
  const botId = value.service.resolveDispatchBotId(dispatchId)
  const sessionId = input.sessionId ?? `worker-${input.agent}-review`
  const binding = await value.service.bindWorkerMemory({
    sessionId,
    dispatchId,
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

async function bindExplicitWorker(
  value: Harness,
  input: { agent: 'codex' | 'dsh'; dispatchId?: string; sessionId?: string }
) {
  const dispatchId = input.dispatchId ?? 'dispatch-a'
  return value.service.bindWorkerMemory({
    sessionId: input.sessionId ?? `worker-${input.agent}-production`,
    dispatchId,
    botId: value.service.resolveDispatchBotId(dispatchId),
    kind: 'structured',
    agent: input.agent,
    worktreeId: value.sharedDir,
    launchDirectory: value.sharedDir
  })
}

function productionWorkerTools(value: Harness, sessionId: string, agent: 'codex' | 'dsh') {
  return mergeSessionMemoryTools(
    value.service.coordinator,
    agentSessionRecordFixture({
      sessionId,
      provider: agent,
      location: { workspaceId: value.sharedDir }
    }),
    value.sharedDir,
    SessionMcpTools.none,
    { relays: false }
  )
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('worker memory review fixes', () => {
  it('denies orchestrated worker sessions without a trusted active dispatch', async () => {
    const value = await harness()
    for (const sessionId of ['worker-child', 'worker-u', 'worker-old']) {
      const resolved = await value.service.coordinator.resolveSessionScope({
        sessionId,
        workspaceId: value.sharedDir,
        launchDirectory: value.sharedDir
      })
      expect(resolved).toBeNull()
      const tools = await mergeSessionMemoryTools(
        value.service.coordinator,
        agentSessionRecordFixture({
          sessionId,
          provider: 'codex',
          location: { workspaceId: value.sharedDir }
        }),
        value.sharedDir,
        SessionMcpTools.none,
        { relays: false }
      )
      expect(tools.servers).toEqual([])
      expect(
        await value.service.coordinator.beforeTurnRecall({
          sessionId,
          workspaceId: value.sharedDir,
          launchDirectory: value.sharedDir,
          message: userMessage('Find the hidden answer')
        })
      ).toBeNull()
      await value.service.coordinator.afterTurnRetain({
        sessionId,
        workspaceId: value.sharedDir,
        launchDirectory: value.sharedDir,
        turnId: `denied-${sessionId}`,
        messages: [{ role: 'user', text: 'do work' }]
      })
    }
    expect(value.state.beforeTurn).toEqual([])
    expect(value.state.afterTurn).toEqual([])

    const worker = await value.service.coordinator.resolveSessionScope({
      sessionId: 'worker-a',
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir
    })
    expect(worker?.bot.id).toBe('bot-a')
    expect(worker?.ctx.sessionRole).toBe('worker-dispatch')
    const workerTools = await mergeSessionMemoryTools(
      value.service.coordinator,
      agentSessionRecordFixture({
        sessionId: 'worker-a',
        provider: 'codex',
        location: { workspaceId: value.sharedDir }
      }),
      value.sharedDir,
      SessionMcpTools.none,
      { relays: false }
    )
    expect(firstServerUrl(workerTools)).toContain('/memory-mcp/fake-mem/mcp')
    const botTools = await mergeSessionMemoryTools(
      value.service.coordinator,
      agentSessionRecordFixture({
        sessionId: 'chat-bot-a',
        provider: 'codex',
        location: { workspaceId: folderWorkspaceKey('ws-alpha') }
      }),
      value.botHome(value.bots[0]!),
      SessionMcpTools.none,
      { relays: false, sessionRole: 'bot-chat' }
    )
    expect(firstServerUrl(botTools)).toContain('/memory-mcp/fake-mem/mcp')
  })

  it('revokes the old grant immediately while the end hook is paused and keeps the new one', async () => {
    const value = await harness()
    const worker = await bind(value, { agent: 'codex', sessionId: 'worker-end-hook' })
    const gate = deferred()
    let endStarted = false
    const originalEnd = value.provider.onSessionEnd
    value.provider.onSessionEnd = async (ctx) => {
      endStarted = true
      await gate.promise
      await originalEnd?.(ctx)
    }
    const releasing = value.service.releaseWorkerMemoryDispatch('dispatch-a', 'released')
    await vi.waitFor(() => expect(endStarted).toBe(true))
    let next: Awaited<ReturnType<typeof bind>> | null = null
    try {
      expect((await mcpCall(worker.tools, { tool: 'recall', query: 'alpha' })).status).toBe(401)
      next = await bind(value, {
        agent: 'codex',
        sessionId: 'worker-end-hook',
        dispatchId: 'dispatch-a2'
      })
      expect(
        (await mcpCall(next.tools, { tool: 'write', content: 'new-dispatch-grant' })).status
      ).toBe(200)
    } finally {
      gate.resolve()
      await releasing
    }
    expect((await mcpCall(worker.tools, { tool: 'recall', query: 'alpha' })).status).toBe(401)
    if (!next) {
      throw new Error('new dispatch binding was not created')
    }
    expect(
      (await mcpCall(next.tools, { tool: 'recall', query: 'new-dispatch-grant' })).status
    ).toBe(200)
  })

  it('aborts an in-flight write when its dispatch ends while the end hook is paused', async () => {
    const value = await harness({ slowWritePrefix: 'slow-marker' })
    const worker = await bind(value, { agent: 'codex', sessionId: 'worker-inflight' })
    const gate = deferred()
    let endStarted = false
    value.provider.onSessionEnd = async () => {
      endStarted = true
      await gate.promise
    }
    const pending = mcpCall(worker.tools, {
      tool: 'write',
      content: 'slow-marker-payload'
    })
    await vi.waitFor(() =>
      expect(
        value.upstream.calls.some((call) =>
          JSON.stringify(call.body).includes('slow-marker-payload')
        )
      ).toBe(true)
    )
    const releasing = value.service.releaseWorkerMemoryDispatch('dispatch-a', 'released')
    await vi.waitFor(() => expect(endStarted).toBe(true))
    let status = -1
    try {
      status = (await pending).status
    } finally {
      gate.resolve()
      await releasing
    }
    expect(status).toBe(404)
    expect(
      value.upstream.banks
        .get('bank-bot-a')
        ?.some((entry) => entry.content.includes('slow-marker-payload')) ?? false
    ).toBe(false)
  })

  it('rejects a relay request whose grant was revoked while validation was pending', async () => {
    const value = await harness()
    const resolved = await value.service.coordinator.resolveSessionScope({
      sessionId: 'worker-a',
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir
    })
    if (!resolved) {
      throw new Error('expected a resolved worker scope')
    }
    const gate = deferred()
    let validateStarted = false
    const grant = await value.relay.grantMemoryScope({
      owner: 'bot-a',
      providerId: 'fake-mem',
      scopeCtx: resolved.ctx,
      upstream: {
        transport: 'http',
        url: value.upstream.url,
        headers: { authorization: 'Bearer bot-key-bot-a-secret' }
      },
      validate: async () => {
        validateStarted = true
        await gate.promise
        return resolved.ctx
      }
    })
    const callsBefore = value.upstream.calls.length
    const responsePromise = fetch(grant.mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${grant.token}`
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    })
    await vi.waitFor(() => expect(validateStarted).toBe(true))
    value.relay.revokeMemorySession('worker-a')
    gate.resolve()
    const response = await responsePromise
    expect(response.status).toBe(401)
    expect(value.upstream.calls.length).toBe(callsBefore)
  })

  it('rejects deep identity overrides and infers only basic memory operations', async () => {
    const value = await harness()
    const worker = await bind(value, { agent: 'codex', sessionId: 'worker-authz-basic' })
    let callsBefore = value.upstream.calls.length
    const deep = await mcpCall(worker.tools, {
      tool: 'recall',
      query: 'alpha',
      a: { b: { c: { d: { e: { botId: 'bot-b' } } } } }
    })
    expect(deep.status).toBe(403)
    const management = await mcpCall(worker.tools, { tool: 'delete_memory', query: 'alpha' })
    expect(management.status).toBe(403)
    expect(value.upstream.calls.length).toBe(callsBefore)

    callsBefore = value.upstream.calls.length
    expect((await mcpCall(worker.tools, { tool: 'recall', query: 'alpha' })).status).toBe(200)
    expect((await mcpCall(worker.tools, { tool: 'write', content: 'basic-write' })).status).toBe(
      200
    )
    expect(value.upstream.calls.length).toBe(callsBefore + 2)
  })

  it('treats explicit toolOperations as the allowlist and invalidates grants when it changes', async () => {
    const value = await harness()
    const original = value.provider.getSessionMcpConfig
    if (!original) {
      throw new Error('Expected provider session MCP config')
    }
    const setToolOperations = (operations?: MemoryMcpToolOperation[]): void => {
      value.provider.getSessionMcpConfig = async (ctx, auth) => {
        const config = await original(ctx, auth)
        return operations === undefined || !config
          ? config
          : { ...config, toolOperations: operations }
      }
    }
    setToolOperations([])
    const empty = await bind(value, { agent: 'codex', sessionId: 'worker-empty-table' })
    let callsBefore = value.upstream.calls.length
    expect((await mcpCall(empty.tools, { tool: 'recall', query: 'alpha' })).status).toBe(403)
    expect(value.upstream.calls.length).toBe(callsBefore)

    setToolOperations([{ name: 'recall', access: 'read', scope: 'botPrivate' }])
    const readOnly = await bind(value, { agent: 'codex', sessionId: 'worker-read-only' })
    callsBefore = value.upstream.calls.length
    expect((await mcpCall(readOnly.tools, { tool: 'recall', query: 'alpha' })).status).toBe(200)
    expect(value.upstream.calls.length).toBe(callsBefore + 1)
    callsBefore = value.upstream.calls.length
    expect((await mcpCall(readOnly.tools, { tool: 'write', content: 'no-write' })).status).toBe(403)
    expect(value.upstream.calls.length).toBe(callsBefore)

    setToolOperations([
      { name: 'recall', access: 'read', scope: 'botPrivate' },
      { name: 'write', access: 'write', scope: 'botPrivate' }
    ])
    const explicit = await bind(value, { agent: 'codex', sessionId: 'worker-explicit-table' })
    callsBefore = value.upstream.calls.length
    expect((await mcpCall(explicit.tools, { tool: 'recall', query: 'alpha' })).status).toBe(200)
    expect(
      (await mcpCall(explicit.tools, { tool: 'write', content: 'explicit-write' })).status
    ).toBe(200)
    expect(value.upstream.calls.length).toBe(callsBefore + 2)

    setToolOperations([{ name: 'recall', access: 'read', scope: 'botPrivate' }])
    callsBefore = value.upstream.calls.length
    expect((await mcpCall(explicit.tools, { tool: 'recall', query: 'alpha' })).status).toBe(401)
    expect(value.upstream.calls.length).toBe(callsBefore)
  })

  it('invalidates an old grant when worker permissions change', async () => {
    const value = await harness()
    const worker = await bind(value, { agent: 'codex', sessionId: 'worker-permission-change' })
    const resolved = await value.service.coordinator.resolveSessionScope({
      sessionId: worker.sessionId,
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir
    })
    const projectKey = resolved?.ctx.projectKey
    if (!projectKey) {
      throw new Error('expected a worker project key')
    }
    value.bots[0]!.projectId = undefined
    value.bots[0]!.externalMemory = {
      ...value.bots[0]!.externalMemory!,
      linkedProjectKeys: [projectKey]
    }
    const callsBefore = value.upstream.calls.length
    expect((await mcpCall(worker.tools, { tool: 'recall', query: 'alpha' })).status).toBe(401)
    expect(value.upstream.calls.length).toBe(callsBefore)
  })

  it('keeps worker manual mode free of automatic writes while active tools work', async () => {
    const value = await harness()
    value.bots[0]!.externalMemory = {
      ...value.bots[0]!.externalMemory!,
      autoInjectMode: 'manual'
    }
    const worker = await bind(value, { agent: 'codex', sessionId: 'worker-manual-review' })
    await value.service.coordinator.afterTurnRetain({
      sessionId: worker.sessionId,
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir,
      sessionRole: 'worker-dispatch',
      turnId: 'manual-turn',
      messages: [
        { role: 'user', text: 'manual work' },
        { role: 'assistant', text: 'manual done' }
      ]
    })
    expect(value.state.afterTurn).toEqual([])
    expect(
      (await mcpCall(worker.tools, { tool: 'write', content: 'manual-active-write' })).status
    ).toBe(200)
  })

  for (const agent of ['codex', 'dsh'] as const) {
    it(`recalls a topic from a fresh bot session through production mergeSessionMemoryTools (${agent})`, async () => {
      const value = await harness()
      const worker = await bind(value, { agent, sessionId: `worker-merge-${agent}` })
      const topic = `release-readiness-${agent}`
      const marker = `marker-${randomUUID()}`
      expect(topic).not.toContain(marker)
      expect(
        (await mcpCall(worker.tools, { tool: 'write', content: `${topic} ${marker}` })).status
      ).toBe(200)
      const fresh = await mergeSessionMemoryTools(
        value.service.coordinator,
        agentSessionRecordFixture({
          sessionId: `fresh-merge-${agent}-${randomUUID()}`,
          provider: agent,
          location: { workspaceId: folderWorkspaceKey('ws-alpha') }
        }),
        value.botHome(value.bots[0]!),
        SessionMcpTools.none,
        { relays: false }
      )
      expect(firstServerUrl(fresh)).toContain('/memory-mcp/fake-mem/mcp')
      const recalled = await mcpCall(fresh, { tool: 'recall', query: topic })
      expect(recalled.status).toBe(200)
      const text = JSON.stringify(recalled.json.items)
      expect(text).toContain(marker)
      expect(text).toContain('https://memory.example/bank-bot-a/')
    })
  }

  for (const agent of ['codex', 'dsh'] as const) {
    it(`binds a ${agent} worker from production mergeSessionMemoryTools and handles release/redispatch`, async () => {
      const value = await harness()
      const sessionId = `worker-production-${agent}-${randomUUID()}`
      const binding = await bindExplicitWorker(value, { agent, sessionId })
      const workerTools = await productionWorkerTools(value, binding.sessionId, agent)
      expect(firstServerUrl(workerTools)).toContain('/memory-mcp/fake-mem/mcp')
      const topic = `worker-topic-${agent}-${randomUUID()}`
      const marker = `worker-marker-${randomUUID()}`
      expect(topic).not.toContain(marker)
      expect(
        (await mcpCall(workerTools, { tool: 'write', content: `${topic} ${marker}` })).status
      ).toBe(200)
      const recalled = await mcpCall(workerTools, { tool: 'recall', query: topic })
      expect(recalled.status).toBe(200)
      expect(JSON.stringify(recalled.json.items)).toContain(marker)

      const fresh = await mergeSessionMemoryTools(
        value.service.coordinator,
        agentSessionRecordFixture({
          sessionId: `fresh-worker-production-${agent}-${randomUUID()}`,
          provider: agent,
          location: { workspaceId: folderWorkspaceKey('ws-alpha') }
        }),
        value.botHome(value.bots[0]!),
        SessionMcpTools.none,
        { relays: false }
      )
      expect(firstServerUrl(fresh)).toContain('/memory-mcp/fake-mem/mcp')
      const freshRecalled = await mcpCall(fresh, { tool: 'recall', query: topic })
      expect(freshRecalled.status).toBe(200)
      const freshText = JSON.stringify(freshRecalled.json.items)
      expect(freshText).toContain(marker)
      expect(freshText).toContain('https://memory.example/bank-bot-a/')

      await value.service.releaseWorkerMemoryDispatch('dispatch-a', 'released')
      const callsBefore = value.upstream.calls.length
      expect((await mcpCall(workerTools, { tool: 'recall', query: topic })).status).toBe(401)
      expect(value.upstream.calls.length).toBe(callsBefore)
      const nextBinding = await bindExplicitWorker(value, {
        agent,
        dispatchId: 'dispatch-a2',
        sessionId
      })
      const nextTools = await productionWorkerTools(value, nextBinding.sessionId, agent)
      expect(firstServerUrl(nextTools)).toContain('/memory-mcp/fake-mem/mcp')
      expect(
        (await mcpCall(nextTools, { tool: 'write', content: `new-${topic} ${marker}` })).status
      ).toBe(200)
      expect((await mcpCall(nextTools, { tool: 'recall', query: `new-${topic}` })).status).toBe(200)
      expect((await mcpCall(workerTools, { tool: 'recall', query: topic })).status).toBe(401)
    })
  }

  it('rejects an explicit binding instance that does not match the trusted resolved binding', async () => {
    const value = await harness()
    const binding = await bindExplicitWorker(value, {
      agent: 'codex',
      sessionId: `worker-instance-${randomUUID()}`
    })
    const record = agentSessionRecordFixture({
      sessionId: binding.sessionId,
      provider: 'codex',
      location: { workspaceId: value.sharedDir }
    })
    const mismatched = await value.service.coordinator.resolveSessionMemoryTools(
      record,
      value.sharedDir,
      SessionMcpTools.none,
      { bindingInstanceId: randomUUID() }
    )
    expect(mismatched.servers).toEqual([])
    const matched = await value.service.coordinator.resolveSessionMemoryTools(
      record,
      value.sharedDir,
      SessionMcpTools.none,
      { bindingInstanceId: binding.instanceId }
    )
    expect(firstServerUrl(matched)).toContain('/memory-mcp/fake-mem/mcp')
  })

  it('rejects inherited tool names when the provider omits toolOperations', async () => {
    const value = await harness()
    const worker = await bind(value, { agent: 'codex', sessionId: 'worker-inherited-tool-names' })
    const callsBefore = value.upstream.calls.length
    for (const tool of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect((await mcpCall(worker.tools, { tool, query: 'alpha' })).status).toBe(403)
    }
    expect(value.upstream.calls.length).toBe(callsBefore)
  })
})

import { registerS08T01Cases } from './worker-memory-s08-t01.test-cases'
import { registerS08T01Ac03Cases } from './worker-memory-s08-t01-ac03.test-cases'
import { registerS08T02Ac01Cases } from './worker-memory-s08-t02-ac01.test-cases'
import { registerS08T02Ac03Cases } from './worker-memory-s08-t02-ac03.test-cases'
import { registerS08T01BindingCases } from './worker-memory-s08-t01-binding.test-cases'
import { registerS08T02AuthCases } from './worker-memory-s08-t02-auth.test-cases'
import { registerS08T02PrivateCases } from './worker-memory-s08-t02-private.test-cases'
import { registerS08T02LateCases } from './worker-memory-s08-t02-late.test-cases'
import { registerS08McpContractCases } from './worker-memory-s08-mcp-contract.test-cases'
import { registerS08DispatchPermissionCases } from './worker-memory-s08-dispatch-permissions.test-cases'
import { registerS08ExperienceMcpCases } from './worker-memory-s08-experience-mcp.test-cases'
import { registerS08T02GrantCases } from './worker-memory-s08-t02-grant.test-cases'
import { registerS08T02GrantGapCases } from './worker-memory-s08-t02-grant-gap.test-cases'
import { registerS08T02GrantLifecycleCases } from './worker-memory-s08-t02-grant-lifecycle.test-cases'
import { registerS08DispatchCredentialCases } from './worker-memory-s08-dispatch-credentials.test-cases'

registerS08T01Cases(harness)
registerS08T01Ac03Cases(harness)
registerS08T02Ac01Cases(harness)
registerS08T02Ac03Cases(harness)
registerS08T01BindingCases(harness)
registerS08T02AuthCases(harness)
registerS08T02PrivateCases(harness)
registerS08T02LateCases(harness)
registerS08McpContractCases(harness)
registerS08DispatchPermissionCases(harness)
registerS08ExperienceMcpCases(harness)
registerS08T02GrantCases(harness)
registerS08T02GrantGapCases(harness)
registerS08T02GrantLifecycleCases(harness)
registerS08DispatchCredentialCases(harness)
