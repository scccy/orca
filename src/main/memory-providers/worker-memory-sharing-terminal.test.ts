import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { adoptTerminalWorkerMemory } from '../runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import { setupHarness } from './worker-memory-test-harness'
import { cleanupWorkerMemoryTestResources, mcpCall } from './worker-memory-test-support'

afterEach(cleanupWorkerMemoryTestResources)

type Harness = Awaited<ReturnType<typeof setupHarness>>
type Agent = 'codex' | 'dsh'
const execFileAsync = promisify(execFile)

async function sharedFixture(value: Harness) {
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
  value.bots[0]!.externalMemory!.linkedProjectKeys = [projectKey]
  const markerA = `SHARED-ALPHA-${crypto.randomUUID()}`
  const markerB = `PRIVATE-BETA-${crypto.randomUUID()}`
  const markerOther = `SAME-PROJECT-OTHER-BANK-${crypto.randomUUID()}`
  const sourceA = `https://memory.example/kb-bot-a/project-doc-${crypto.randomUUID()}`
  value.upstream.banks.set('kb-bot-a', [
    {
      content: `shared-topic ${markerA} project-doc-alpha`,
      source: sourceA
    }
  ])
  value.upstream.banks.set('bank-bot-b', [
    {
      content: `shared-topic beta-control ${markerB}`,
      source: 'https://memory.example/bank-bot-b/1'
    }
  ])
  value.upstream.banks.set('bank-other-same-project', [
    {
      content: `same-project unauthorized ${markerOther}`,
      source: 'https://memory.example/bank-other-same-project/1'
    }
  ])
  return { markerA, markerB, markerOther, sourceA }
}

async function terminalTools(
  value: Harness,
  input: {
    agent: Agent
    dispatchId: string
    botId: 'bot-a' | 'bot-b'
    handle: string
    sessionId: string
  }
) {
  const binding = await value.service.bindWorkerMemory({
    sessionId: input.sessionId,
    dispatchId: input.dispatchId,
    botId: input.botId,
    kind: 'terminal',
    agent: input.agent,
    worktreeId: value.sharedDir,
    terminalHandle: input.handle,
    launchDirectory: value.sharedDir
  })
  const tools = await value.service.resolveWorkerMemoryTools({
    binding,
    provider: input.agent,
    workspaceId: value.sharedDir,
    launchDirectory: value.sharedDir
  })
  value.setIncarnation(input.handle)
  value.service.activateWorkerTerminalMemoryChannel(input.handle)
  return { binding, tools }
}

async function adopt(
  value: Harness,
  input: { dispatchId: string; handle: string; agent: Agent }
): Promise<void> {
  const runtime = {
    bots: { list: () => value.bots },
    memoryProviders: value.service,
    createTerminal: vi.fn()
  }
  const warning = await adoptTerminalWorkerMemory({
    runtime,
    dispatchId: input.dispatchId,
    worktreeId: value.sharedDir,
    terminalHandle: input.handle,
    agent: input.agent
  })
  expect(warning).toBeUndefined()
}

function banksSnapshot(value: Harness): string {
  return JSON.stringify([...value.upstream.banks.entries()])
}

describe('terminal worker shared project knowledge isolation', () => {
  it('gives fresh and adopted terminal Codex/DSH workers the same topic while separating project KB and private banks', async () => {
    for (const agent of ['codex', 'dsh'] as const) {
      const value = await setupHarness()
      try {
        const { markerA, markerB, sourceA } = await sharedFixture(value)
        const projectKey = (
          await value.service.scopeResolver.resolveProjectKeyForDirectory(value.sharedDir)
        ).projectKey
        const handleA = `term-${agent}-a`
        const freshA = await terminalTools(value, {
          agent,
          dispatchId: 'dispatch-a',
          botId: 'bot-a',
          handle: handleA,
          sessionId: `terminal-worker:dispatch-a:${agent}`
        })
        const recalledA = await mcpCall(freshA.tools, { tool: 'recall', query: 'shared-topic' })
        expect(recalledA.status).toBe(200)
        expect(JSON.stringify(recalledA.json.items)).toContain(markerA)
        expect(JSON.stringify(recalledA.json.items)).toContain(sourceA)
        expect(JSON.stringify(recalledA.json.items)).not.toContain(markerB)
        expect(value.upstream.calls.at(-1)!.bank).toBe('kb-bot-a')
        expect(value.upstream.calls.at(-1)!.scope.permissions).toEqual({
          botPrivate: 'rw',
          botProject: 'rw',
          projectShared: 'ro',
          sessionScratch: 'rw'
        })

        const freshB = await terminalTools(value, {
          agent,
          dispatchId: 'dispatch-b',
          botId: 'bot-b',
          handle: `term-${agent}-b`,
          sessionId: `terminal-worker:dispatch-b:${agent}`
        })
        const recalledB = await mcpCall(freshB.tools, { tool: 'recall', query: 'shared-topic' })
        expect(recalledB.status).toBe(200)
        expect(JSON.stringify(recalledB.json.items)).toContain(markerB)
        expect(JSON.stringify(recalledB.json.items)).not.toContain(markerA)
        expect(value.upstream.calls.at(-1)!.bank).toBe('bank-bot-b')
        expect(value.upstream.calls.at(-1)!.scope.permissions).toEqual({
          botPrivate: 'rw',
          botProject: 'none',
          projectShared: 'none',
          sessionScratch: 'rw'
        })

        await value.service.releaseWorkerMemoryDispatch('dispatch-a', 'worker_released')
        await adopt(value, { dispatchId: 'dispatch-a2', handle: handleA, agent })
        const adoptedRecall = await mcpCall(freshA.tools, {
          tool: 'recall',
          query: 'shared-topic'
        })
        expect(adoptedRecall.status).toBe(200)
        expect(JSON.stringify(adoptedRecall.json.items)).toContain(markerA)
        expect(JSON.stringify(adoptedRecall.json.items)).toContain(sourceA)
        expect(JSON.stringify(adoptedRecall.json.items)).not.toContain(markerB)
        const adoptedMarker = `ADOPTED-${agent}-${crypto.randomUUID()}`
        const adoptedWrite = await mcpCall(freshA.tools, {
          tool: 'write',
          content: adoptedMarker
        })
        expect(adoptedWrite.status).toBe(200)
        const channel = value.service.getActiveWorkerTerminalMemoryChannel(handleA)
        expect(channel?.audit.map((entry) => entry.event)).toEqual(['created', 'continued'])

        const callsBeforeT19 = value.upstream.calls.length
        for (const tools of [freshA.tools, freshB.tools]) {
          for (const tool of [
            'delete_document',
            'list_documents',
            'get_document',
            'create_document',
            'update_document',
            'bind_kb',
            'unbind_kb'
          ]) {
            const refused = await mcpCall(tools, {
              tool,
              documentId: 'doc-shared',
              kbId: 'kb-bot-a'
            })
            expect(refused.status).toBe(403)
            expect(JSON.stringify(refused.json)).toContain(
              'Memory management operations are not available to bot or worker memory tools.'
            )
          }
          for (const tool of ['write_shared_memory', 'write_kb', 'write_knowledge']) {
            const refused = await mcpCall(tools, { tool, content: `denied-${tool}` })
            expect(refused.status).toBe(403)
          }
        }
        expect(value.upstream.calls.length).toBe(callsBeforeT19)
        expect([...(value.state.kbLinks ?? [])]).toEqual([`bot-a:${projectKey}`])
        const recalledAfterT19 = await mcpCall(freshA.tools, {
          tool: 'recall',
          query: 'shared-topic'
        })
        expect(JSON.stringify(recalledAfterT19.json.items)).toContain(markerA)
        const privateTerminalMarker = `TERMINAL-PRIVATE-${crypto.randomUUID()}`
        const privateTerminalWrite = await mcpCall(freshB.tools, {
          tool: 'write',
          content: privateTerminalMarker
        })
        expect(privateTerminalWrite.status).toBe(200)
        expect(String(privateTerminalWrite.json.source)).toContain(
          'https://memory.example/bank-bot-b/'
        )
        const privateTerminalRecall = await mcpCall(freshB.tools, {
          tool: 'recall',
          query: privateTerminalMarker
        })
        expect(JSON.stringify(privateTerminalRecall.json.items)).toContain(privateTerminalMarker)
        const alphaPrivateRead = await mcpCall(freshA.tools, {
          tool: 'recall',
          query: privateTerminalMarker
        })
        expect(JSON.stringify(alphaPrivateRead.json.items)).not.toContain(privateTerminalMarker)
      } finally {
        await value.cleanup()
      }
    }
  })

  it('rejects explicit unauthorized bank selection for structured and terminal workers without leaking or mutating banks', async () => {
    for (const agent of ['codex', 'dsh'] as const) {
      const value = await setupHarness()
      try {
        const { markerA, markerB, markerOther } = await sharedFixture(value)
        const privateA = `ALPHA-PRIVATE-${crypto.randomUUID()}`
        value.upstream.banks.set('bank-bot-a', [
          { content: `private-a ${privateA}`, source: 'https://memory.example/bank-bot-a/1' }
        ])
        const bindingA = await value.service.bindWorkerMemory({
          sessionId: `worker-t18-structured-a-${agent}`,
          dispatchId: 'dispatch-a',
          botId: 'bot-a',
          kind: 'structured',
          agent,
          worktreeId: value.sharedDir,
          launchDirectory: value.sharedDir
        })
        const structuredA = await value.service.resolveWorkerMemoryTools({
          binding: bindingA,
          provider: agent,
          workspaceId: value.sharedDir,
          launchDirectory: value.sharedDir
        })
        const handleA = `term-t18-${agent}-a`
        const terminalA = await terminalTools(value, {
          agent,
          dispatchId: 'dispatch-a2',
          botId: 'bot-a',
          handle: handleA,
          sessionId: `terminal-worker:t18-${agent}:a`
        })
        for (const tools of [structuredA, terminalA.tools]) {
          const snapshot = banksSnapshot(value)
          for (const args of [
            { bank: 'bank-bot-b' },
            { bank: 'bank-other-same-project' },
            { bankId: 'bank-bot-b' },
            { bankId: 'bank-other-same-project' },
            { bankName: 'bank-other-same-project' },
            { kbId: 'kb-bot-b' },
            { kbId: 'kb-other-same-project' },
            { knowledgeBaseId: 'kb-bot-b' }
          ]) {
            for (const call of [
              { tool: 'recall', query: markerB, ...args },
              { tool: 'write', content: `inject-${crypto.randomUUID()}`, ...args }
            ]) {
              const callsBefore = value.upstream.calls.length
              const refused = await mcpCall(tools, call)
              expect(refused.status).toBe(403)
              expect(JSON.stringify(refused.json)).not.toContain(markerB)
              expect(JSON.stringify(refused.json)).not.toContain(markerOther)
              expect(JSON.stringify(refused.json)).not.toContain('unauthorized_bank')
              expect(value.upstream.calls.length).toBe(callsBefore)
            }
          }
          expect(banksSnapshot(value)).toBe(snapshot)
          const ownRead = await mcpCall(tools, { tool: 'recall', query: 'shared-topic' })
          expect(ownRead.status).toBe(200)
          expect(JSON.stringify(ownRead.json.items)).toContain(markerA)
          expect(JSON.stringify(ownRead.json.items)).not.toContain(markerB)
          const ownMarker = `OWN-${agent}-${crypto.randomUUID()}`
          const ownWrite = await mcpCall(tools, { tool: 'write', content: ownMarker })
          expect(ownWrite.status).toBe(200)
          const ownRecall = await mcpCall(tools, { tool: 'recall', query: ownMarker })
          expect(JSON.stringify(ownRecall.json.items)).toContain(ownMarker)
        }

        await value.service.releaseWorkerMemoryDispatch('dispatch-a2', 'worker_released')
        await adopt(value, { dispatchId: 'dispatch-a', handle: handleA, agent })
        const callsBefore = value.upstream.calls.length
        const adoptedRefused = await mcpCall(terminalA.tools, {
          tool: 'recall',
          bank: 'bank-bot-b',
          query: markerB
        })
        expect(adoptedRefused.status).toBe(403)
        expect(JSON.stringify(adoptedRefused.json)).not.toContain(markerB)
        expect(value.upstream.calls.length).toBe(callsBefore)
        const adoptedOwn = await mcpCall(terminalA.tools, {
          tool: 'recall',
          query: 'shared-topic'
        })
        expect(adoptedOwn.status).toBe(200)
        expect(JSON.stringify(adoptedOwn.json.items)).toContain(markerA)
      } finally {
        await value.cleanup()
      }
    }
  })

  it('invalidates old terminal grants after unlink, provider switch, and bot revocation', async () => {
    for (const agent of ['codex', 'dsh'] as const) {
      const value = await setupHarness()
      try {
        const { markerA, markerB } = await sharedFixture(value)
        const botA = value.bots.find((bot) => bot.id === 'bot-a')!
        const projectKey = (
          await value.service.scopeResolver.resolveProjectKeyForDirectory(value.sharedDir)
        ).projectKey
        const firstHandle = `term-invalidate-${agent}`
        const first = await terminalTools(value, {
          agent,
          dispatchId: 'dispatch-a',
          botId: 'bot-a',
          handle: firstHandle,
          sessionId: `terminal-worker:first-${agent}`
        })
        const firstRecall = await mcpCall(first.tools, { tool: 'recall', query: 'shared-topic' })
        expect(firstRecall.status).toBe(200)
        expect(JSON.stringify(firstRecall.json.items)).toContain(markerA)

        await value.provider.sharedKnowledge!.unlinkBotFromProjectKB({
          botId: 'bot-a',
          projectKey
        })
        expect([...(value.state.kbLinks ?? [])]).toEqual([])
        botA.externalMemory!.linkedProjectKeys = []
        const afterUnlink = await mcpCall(first.tools, { tool: 'recall', query: 'shared-topic' })
        expect(afterUnlink.status).toBe(401)
        expect(value.service.getActiveWorkerTerminalMemoryChannel(firstHandle)).toBeUndefined()

        const fallbackMarker = `PRIVATE-FALLBACK-${crypto.randomUUID()}`
        value.upstream.banks.set('bank-bot-a', [
          {
            content: `private fallback ${fallbackMarker}`,
            source: 'https://memory.example/bank-bot-a/1'
          }
        ])
        const normalTools = await value.service.coordinator.resolveSessionMemoryTools(
          {
            sessionId: `normal-fallback-${crypto.randomUUID()}`,
            provider: 'codex',
            location: { workspaceId: folderWorkspaceKey(botA.folderWorkspaceId) }
          },
          value.botHome(botA),
          SessionMcpTools.none,
          { sessionRole: 'bot-chat' }
        )
        const fallbackRecall = await mcpCall(normalTools, {
          tool: 'recall',
          query: fallbackMarker
        })
        expect(fallbackRecall.status).toBe(200)
        expect(JSON.stringify(fallbackRecall.json.items)).toContain(fallbackMarker)
        expect(value.upstream.calls.at(-1)!.bank).toBe('bank-bot-a')

        await value.provider.sharedKnowledge!.linkBotToProjectKB({
          botId: 'bot-a',
          projectKey,
          kbId: `kb-${projectKey}`,
          permission: 'rw'
        })
        botA.externalMemory!.linkedProjectKeys = [projectKey]
        const secondHandle = `term-switch-${agent}`
        const second = await terminalTools(value, {
          agent,
          dispatchId: 'dispatch-a2',
          botId: 'bot-a',
          handle: secondHandle,
          sessionId: `terminal-worker:second-${agent}`
        })
        const secondRecall = await mcpCall(second.tools, { tool: 'recall', query: 'shared-topic' })
        expect(secondRecall.status).toBe(200)
        expect(JSON.stringify(secondRecall.json.items)).toContain(markerA)
        botA.externalMemory!.providerId = 'other-memory'
        const afterSwitch = await mcpCall(second.tools, { tool: 'recall', query: 'shared-topic' })
        expect(afterSwitch.status).toBe(401)
        expect(value.service.getActiveWorkerTerminalMemoryChannel(secondHandle)).toBeUndefined()
        botA.externalMemory!.providerId = 'fake-mem'

        const handleB = `term-revoke-b-${agent}`
        const terminalB = await terminalTools(value, {
          agent,
          dispatchId: 'dispatch-b',
          botId: 'bot-b',
          handle: handleB,
          sessionId: `terminal-worker:revoke-b-${agent}`
        })
        const recallB = await mcpCall(terminalB.tools, { tool: 'recall', query: 'shared-topic' })
        expect(recallB.status).toBe(200)
        expect(JSON.stringify(recallB.json.items)).toContain(markerB)

        const thirdHandle = `term-revoke-a-${agent}`
        const third = await terminalTools(value, {
          agent,
          dispatchId: 'dispatch-a',
          botId: 'bot-a',
          handle: thirdHandle,
          sessionId: `terminal-worker:third-${agent}`
        })
        const thirdRecall = await mcpCall(third.tools, { tool: 'recall', query: 'shared-topic' })
        expect(thirdRecall.status).toBe(200)
        await value.service.revokeWorkerMemoryBot('bot-a', 'bot_revoked')
        const afterRevoke = await mcpCall(third.tools, { tool: 'recall', query: 'shared-topic' })
        expect(afterRevoke.status).toBe(401)
        expect(value.service.getActiveWorkerTerminalMemoryChannel(thirdHandle)).toBeUndefined()
        const recalledBAfter = await mcpCall(terminalB.tools, {
          tool: 'recall',
          query: 'shared-topic'
        })
        expect(recalledBAfter.status).toBe(200)
        expect(JSON.stringify(recalledBAfter.json.items)).toContain(markerB)
      } finally {
        await value.cleanup()
      }
    }
  })

  it('revokes terminal channels when the same directory identity changes repository', async () => {
    for (const agent of ['codex', 'dsh'] as const) {
      const value = await setupHarness()
      try {
        await sharedFixture(value)
        const handle = `term-identity-${agent}`
        const terminal = await terminalTools(value, {
          agent,
          dispatchId: 'dispatch-a',
          botId: 'bot-a',
          handle,
          sessionId: `terminal-worker:dispatch-a:identity-${agent}`
        })
        const initialRecall = await mcpCall(terminal.tools, {
          tool: 'recall',
          query: 'shared-topic'
        })
        expect(initialRecall.status).toBe(200)
        const channel = value.service.getActiveWorkerTerminalMemoryChannel(handle)
        expect(channel).toBeDefined()

        await execFileAsync('git', ['init'], { cwd: value.sharedDir })
        const upstreamCalls = value.upstream.calls.length
        const afterIdentityChange = await mcpCall(terminal.tools, {
          tool: 'recall',
          query: 'shared-topic'
        })
        expect(afterIdentityChange.status).toBe(401)
        expect(value.upstream.calls.length).toBe(upstreamCalls)
        expect(value.service.getActiveWorkerTerminalMemoryChannel(handle)).toBeUndefined()
        expect(value.service.workerTerminalChannels.get(channel!.id)?.revokedReason).toBe(
          'project_changed'
        )
        const resolved = await value.service.scopeResolver.resolveProjectKeyForDirectory(
          value.sharedDir
        )
        expect(resolved.projectKey).not.toBe(channel!.projectKey)
      } finally {
        await value.cleanup()
      }
    }
  })
})
