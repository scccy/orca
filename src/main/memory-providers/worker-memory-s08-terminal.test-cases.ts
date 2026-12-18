import { describe, expect, it } from 'vitest'
import { adoptTerminalWorkerMemory } from '../runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import { setupHarness } from './worker-memory-test-harness'
import { mcpCall } from './worker-memory-test-support'

export function registerS08TerminalCases(): void {
  describe('S08 T02 terminal dispatch continuation', () => {
    it('S08/T02-AC01 terminal redispatch and new run keep W1 while changing dispatch and run identity', async () => {
      const h = await setupHarness()
      try {
        h.db.exec(`
          INSERT INTO runs VALUES ('run-t02-term-r1', 'chat-bot-a'), ('run-t02-term-r2', 'chat-bot-a');
          INSERT INTO dispatch_contexts VALUES
            ('t02-term-d1', 'run-t02-term-r1', 'chat-bot-a', 't02-term-worker', 40, 'dispatched'),
            ('t02-term-d2', 'run-t02-term-r1', 'chat-bot-a', 't02-term-worker', 41, 'dispatched'),
            ('t02-term-d3', 'run-t02-term-r2', 'chat-bot-a', 't02-term-worker', 42, 'dispatched');
          INSERT INTO worker_dispatches VALUES
            ('t02-term-d1', 'W1', 40),
            ('t02-term-d2', 'W1', 41),
            ('t02-term-d3', 'W1', 42);
        `)
        const projectKey = (
          await h.service.scopeResolver.resolveProjectKeyForDirectory(h.sharedDir)
        ).projectKey
        const handle = 'term-t02-ac01-w1'
        const sessionId = 'terminal-worker:t02-term-d1:first'
        const binding1 = await h.service.bindWorkerMemory({
          sessionId,
          dispatchId: 't02-term-d1',
          botId: 'bot-a',
          kind: 'terminal',
          agent: 'codex',
          worktreeId: 'W1',
          terminalHandle: handle,
          launchDirectory: h.sharedDir
        })
        const tools1 = await h.service.resolveWorkerMemoryTools({
          binding: binding1,
          provider: 'codex',
          workspaceId: 'W1',
          launchDirectory: h.sharedDir
        })
        h.setIncarnation(handle)
        h.service.activateWorkerTerminalMemoryChannel(handle)
        const initialChannel = h.service.getActiveWorkerTerminalMemoryChannel(handle)!
        expect((await mcpCall(tools1, { tool: 'write', content: 'T02-TERM-D1' })).status).toBe(200)

        expect(
          await adoptTerminalWorkerMemory({
            runtime: { memoryProviders: h.service },
            dispatchId: 't02-term-d2',
            worktreeId: 'W1',
            terminalHandle: handle,
            agent: 'codex'
          })
        ).toBeUndefined()
        const active2 = h.service.workerBindings
          .listActive()
          .find((entry) => entry.terminalHandle === handle)!
        expect(h.service.workerBindings.active(sessionId)).toBeNull()
        expect((await mcpCall(tools1, { tool: 'write', content: 'T02-TERM-D2' })).status).toBe(200)
        expect(h.upstream.calls.at(-1)!.scope).toMatchObject({
          botId: 'bot-a',
          projectKey,
          worktreeId: 'W1',
          runId: 'run-t02-term-r1',
          dispatchId: 't02-term-d2',
          caller: { kind: 'worker', id: active2.sessionId }
        })
        const callsBeforeSpoof = h.upstream.calls.length
        expect(
          (
            await mcpCall(tools1, {
              tool: 'write',
              content: 'T02-TERM-FORGED-1',
              dispatchId: 't02-term-d1'
            })
          ).status
        ).toBe(403)
        expect(
          (
            await mcpCall(
              tools1,
              { tool: 'write', content: 'T02-TERM-FORGED-2' },
              {
                'x-orca-memory-dispatch-id': 't02-term-d1',
                'x-orca-memory-run-id': 'run-t02-term-r1'
              }
            )
          ).status
        ).toBe(403)
        expect(h.upstream.calls.length).toBe(callsBeforeSpoof)

        expect(
          await adoptTerminalWorkerMemory({
            runtime: { memoryProviders: h.service },
            dispatchId: 't02-term-d3',
            worktreeId: 'W1',
            terminalHandle: handle,
            agent: 'codex'
          })
        ).toBeUndefined()
        const active3 = h.service.workerBindings
          .listActive()
          .find((entry) => entry.terminalHandle === handle)!
        expect(h.service.workerBindings.active(active2.sessionId)).toBeNull()
        expect((await mcpCall(tools1, { tool: 'write', content: 'T02-TERM-D3' })).status).toBe(200)

        const channel = h.service.getActiveWorkerTerminalMemoryChannel(handle)!
        expect(channel.id).toBe(initialChannel.id)
        expect(channel.audit.map((entry) => entry.event)).toEqual([
          'created',
          'continued',
          'continued'
        ])
        const calls = h.upstream.calls.filter((call) =>
          /T02-TERM-(D1|D2|D3)/.test(JSON.stringify(call.body))
        )
        expect(calls).toHaveLength(3)
        expect(calls.map((call) => call.scope)).toMatchObject([
          {
            botId: 'bot-a',
            projectKey,
            worktreeId: 'W1',
            runId: 'run-t02-term-r1',
            dispatchId: 't02-term-d1',
            caller: { kind: 'worker', id: sessionId }
          },
          {
            botId: 'bot-a',
            projectKey,
            worktreeId: 'W1',
            runId: 'run-t02-term-r1',
            dispatchId: 't02-term-d2',
            caller: { kind: 'worker', id: active2.sessionId }
          },
          {
            botId: 'bot-a',
            projectKey,
            worktreeId: 'W1',
            runId: 'run-t02-term-r2',
            dispatchId: 't02-term-d3',
            caller: { kind: 'worker', id: active3.sessionId }
          }
        ])
        expect(
          h.upstream.calls.every((call) => !JSON.stringify(call.body).includes('FORGED'))
        ).toBe(true)
        const freshTools = await h.service.resolveWorkerMemoryTools({
          binding: active3,
          provider: 'codex',
          workspaceId: 'W1',
          launchDirectory: h.sharedDir
        })
        h.service.revokeWorkerTerminalMemoryChannelByHandle(handle, 'terminal_closed')
        expect(
          (await mcpCall(tools1, { tool: 'write', content: 'T02-TERM-OLD-AUTH' })).status
        ).toBe(401)
        expect(
          (await mcpCall(freshTools, { tool: 'write', content: 'T02-TERM-OLD-AUTH' })).status
        ).toBe(401)
      } finally {
        await h.cleanup()
      }
    })
  })
}
