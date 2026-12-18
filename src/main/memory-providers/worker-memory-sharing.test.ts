import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { setupHarness } from './worker-memory-test-harness'
import { mcpCall } from './worker-memory-test-support'

type Harness = Awaited<ReturnType<typeof setupHarness>>

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

async function harness(): Promise<Harness> {
  const value = await setupHarness()
  cleanups.push(value.cleanup)
  return value
}

async function workerProjectKey(value: Harness): Promise<string> {
  return (await value.service.scopeResolver.resolveProjectKeyForDirectory(value.sharedDir))
    .projectKey
}

async function linkSharedProject(value: Harness, projectKey: string): Promise<void> {
  value.state.kbLinks = new Set()
  await value.provider.sharedKnowledge!.linkBotToProjectKB({
    botId: 'bot-a',
    projectKey,
    kbId: `kb-${projectKey}`,
    permission: 'rw'
  })
  expect([...(value.state.kbLinks ?? [])]).toEqual([`bot-a:${projectKey}`])
}

async function normalTools(
  value: Harness,
  bot: Bot,
  sessionId = `normal-${bot.id}`
): Promise<SessionMcpTools> {
  return value.service.coordinator.resolveSessionMemoryTools(
    {
      sessionId,
      provider: 'codex',
      location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
    },
    value.botHome(bot),
    SessionMcpTools.none,
    { sessionRole: 'bot-chat' }
  )
}

async function bindStructured(
  value: Harness,
  agent: 'codex' | 'dsh',
  dispatchId: 'dispatch-a' | 'dispatch-b',
  botId: 'bot-a' | 'bot-b',
  sessionId: string
) {
  const binding = await value.service.bindWorkerMemory({
    sessionId,
    dispatchId,
    botId,
    kind: 'structured',
    agent,
    worktreeId: value.sharedDir,
    launchDirectory: value.sharedDir
  })
  const tools = await value.service.resolveWorkerMemoryTools({
    binding,
    provider: agent,
    workspaceId: value.sharedDir,
    launchDirectory: value.sharedDir
  })
  return { binding, tools }
}

function toolWriteCalls(value: Harness) {
  return value.upstream.calls.filter((call) => {
    const params = call.body.params
    return (
      call.body.method === 'tools/call' &&
      typeof params === 'object' &&
      params !== null &&
      'name' in params &&
      params.name === 'write'
    )
  })
}

describe('shared project knowledge across normal bots and structured workers', () => {
  it('isolates a linked project KB by role and keeps project shared knowledge read-only', async () => {
    const value = await harness()
    const projectKey = await workerProjectKey(value)
    await linkSharedProject(value, projectKey)
    value.bots[0]!.externalMemory!.linkedProjectKeys = [projectKey]
    const markerA = `SHARED-ALPHA-${crypto.randomUUID()}`
    const markerB = `PRIVATE-BETA-${crypto.randomUUID()}`
    const sourceA = `https://memory.example/kb-bot-a/project-doc-${crypto.randomUUID()}`
    value.upstream.banks.set('kb-bot-a', [
      {
        content: `shared-topic ${markerA} from project doc`,
        source: sourceA
      }
    ])
    value.upstream.banks.set('bank-bot-a', [
      { content: `ALPHA-PRIVATE-ONLY ${markerA}`, source: 'https://memory.example/bank-bot-a/1' }
    ])
    value.upstream.banks.set('bank-bot-b', [
      {
        content: `shared-topic beta-control ${markerB}`,
        source: 'https://memory.example/bank-bot-b/1'
      }
    ])

    const [botA, botB] = value.bots
    const normalA = await normalTools(value, botA!)
    const normalB = await normalTools(value, botB!)
    const recalledA = await mcpCall(normalA, { tool: 'recall', query: 'shared-topic' })
    expect(recalledA.status).toBe(200)
    expect(JSON.stringify(recalledA.json.items)).toContain(markerA)
    expect(JSON.stringify(recalledA.json.items)).toContain(sourceA)
    expect(JSON.stringify(recalledA.json.items)).not.toContain(markerB)
    const callA = value.upstream.calls.at(-1)!
    expect(callA.bank).toBe('kb-bot-a')
    expect(callA.botId).toBe('bot-a')
    expect(callA.scope.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'rw',
      projectShared: 'ro',
      sessionScratch: 'rw'
    })

    const recalledB = await mcpCall(normalB, { tool: 'recall', query: 'shared-topic' })
    expect(recalledB.status).toBe(200)
    expect(JSON.stringify(recalledB.json.items)).toContain(markerB)
    expect(JSON.stringify(recalledB.json.items)).not.toContain(markerA)
    const callB = value.upstream.calls.at(-1)!
    expect(callB.bank).toBe('bank-bot-b')
    expect(callB.botId).toBe('bot-b')
    expect(callB.scope.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'rw'
    })

    for (const agent of ['codex', 'dsh'] as const) {
      const workerA = await bindStructured(
        value,
        agent,
        'dispatch-a',
        'bot-a',
        `worker-review-${agent}-a`
      )
      const workerRecallA = await mcpCall(workerA.tools, {
        tool: 'recall',
        query: 'shared-topic'
      })
      expect(workerRecallA.status).toBe(200)
      expect(JSON.stringify(workerRecallA.json.items)).toContain(markerA)
      expect(JSON.stringify(workerRecallA.json.items)).toContain(sourceA)
      expect(value.upstream.calls.at(-1)!.bank).toBe('kb-bot-a')
      expect(value.upstream.calls.at(-1)!.scope.permissions).toEqual({
        botPrivate: 'rw',
        botProject: 'rw',
        projectShared: 'ro',
        sessionScratch: 'rw'
      })

      const workerB = await bindStructured(
        value,
        agent,
        'dispatch-b',
        'bot-b',
        `worker-review-${agent}-b`
      )
      const workerRecallB = await mcpCall(workerB.tools, {
        tool: 'recall',
        query: 'shared-topic'
      })
      expect(workerRecallB.status).toBe(200)
      expect(JSON.stringify(workerRecallB.json.items)).toContain(markerB)
      expect(JSON.stringify(workerRecallB.json.items)).not.toContain(markerA)
      expect(value.upstream.calls.at(-1)!.bank).toBe('bank-bot-b')
      expect(value.upstream.calls.at(-1)!.scope.permissions).toEqual({
        botPrivate: 'rw',
        botProject: 'none',
        projectShared: 'none',
        sessionScratch: 'rw'
      })
    }
    expect(toolWriteCalls(value)).toHaveLength(0)
    expect(value.state.directRecall).toBe(0)
    expect(value.state.directWrite).toBe(0)
  })

  it('refuses shared management and shared writes through relay while private writes still work', async () => {
    const value = await harness()
    const projectKey = await workerProjectKey(value)
    await linkSharedProject(value, projectKey)
    value.bots[0]!.externalMemory!.linkedProjectKeys = [projectKey]
    const markerA = `SHARED-ALPHA-${crypto.randomUUID()}`
    const privateMarker = `PRIVATE-B-${crypto.randomUUID()}`
    value.upstream.banks.set('kb-bot-a', [
      {
        content: `shared-topic ${markerA}`,
        source: 'https://memory.example/kb-bot-a/project-doc-alpha'
      }
    ])
    value.upstream.banks.set('bank-bot-b', [])
    const [botA, botB] = value.bots
    const normalA = await normalTools(value, botA!)
    const normalB = await normalTools(value, botB!)
    const workerA = await bindStructured(value, 'codex', 'dispatch-a', 'bot-a', 'worker-t19-a')
    const workerB = await bindStructured(value, 'dsh', 'dispatch-b', 'bot-b', 'worker-t19-b')
    const toolSets = [normalA, workerA.tools, normalB, workerB.tools]
    const callsBefore = value.upstream.calls.length

    for (const tools of toolSets) {
      for (const name of [
        'delete_document',
        'list_documents',
        'get_document',
        'create_document',
        'update_document',
        'bind_kb',
        'unbind_kb'
      ]) {
        const refused = await mcpCall(tools, {
          tool: name,
          documentId: 'doc-shared',
          kbId: 'kb-bot-a'
        })
        expect(refused.status).toBe(403)
        expect(JSON.stringify(refused.json)).toContain(
          'Memory management operations are not available to bot or worker memory tools.'
        )
      }
      for (const name of ['write_shared_memory', 'write_kb', 'write_knowledge']) {
        const refused = await mcpCall(tools, {
          tool: name,
          content: `should-not-write-${name}`,
          kbId: 'kb-bot-a'
        })
        expect(refused.status).toBe(403)
      }
    }
    expect(value.upstream.calls.length).toBe(callsBefore)
    expect([...(value.state.kbLinks ?? [])]).toEqual([`bot-a:${projectKey}`])

    const stillRecalled = await mcpCall(normalA, { tool: 'recall', query: 'shared-topic' })
    expect(stillRecalled.status).toBe(200)
    expect(JSON.stringify(stillRecalled.json.items)).toContain(markerA)

    const written = await mcpCall(normalB, { tool: 'write', content: privateMarker })
    expect(written.status).toBe(200)
    expect(String(written.json.source)).toContain('https://memory.example/bank-bot-b/')
    const workerWritten = await mcpCall(workerB.tools, {
      tool: 'write',
      content: `worker-${privateMarker}`
    })
    expect(workerWritten.status).toBe(200)
    const readBack = await mcpCall(normalB, { tool: 'recall', query: privateMarker })
    expect(readBack.status).toBe(200)
    expect(JSON.stringify(readBack.json.items)).toContain(privateMarker)
    const otherWorkerRead = await mcpCall(workerB.tools, {
      tool: 'recall',
      query: privateMarker
    })
    expect(JSON.stringify(otherWorkerRead.json.items)).toContain(privateMarker)
    const alphaRead = await mcpCall(normalA, { tool: 'recall', query: privateMarker })
    expect(JSON.stringify(alphaRead.json.items)).not.toContain(privateMarker)
  })
})
