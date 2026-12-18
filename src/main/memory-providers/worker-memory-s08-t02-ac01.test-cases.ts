import { describe, expect, it } from 'vitest'
import { bindT02Structured, seedT02Dispatches, type S08Harness } from './worker-memory-s08-fixtures'
import { mcpCall } from './worker-memory-test-support'

export function registerS08T02Ac01Cases(
  harness: (options?: { defaultActorId?: string }) => Promise<S08Harness>
): void {
  describe('S08 T02 dispatch continuation and released dispatch access', () => {
    it('S08/T02-AC01 redispatches within one run, then starts a new run on W1, changing only dispatch for redispatch and both run and dispatch for a new run', async () => {
      const value = await harness()
      seedT02Dispatches(value)
      const projectKey = (
        await value.service.scopeResolver.resolveProjectKeyForDirectory(value.sharedDir)
      ).projectKey
      const sessionId = 't02-structured-worker'
      const toolsD1 = await bindT02Structured(value, sessionId, 't02-d1')
      expect((await mcpCall(toolsD1, { tool: 'write', content: 'T02-AC01-D1' })).status).toBe(200)

      const toolsD2 = await bindT02Structured(value, sessionId, 't02-d2')
      expect((await mcpCall(toolsD1, { tool: 'write', content: 'T02-AC01-OLD-1' })).status).toBe(
        401
      )
      expect((await mcpCall(toolsD2, { tool: 'write', content: 'T02-AC01-D2' })).status).toBe(200)

      const toolsD3 = await bindT02Structured(value, sessionId, 't02-d3')
      expect((await mcpCall(toolsD2, { tool: 'write', content: 'T02-AC01-OLD-2' })).status).toBe(
        401
      )
      expect((await mcpCall(toolsD3, { tool: 'write', content: 'T02-AC01-D3' })).status).toBe(200)

      expect(
        (
          await mcpCall(toolsD3, {
            tool: 'write',
            content: 'T02-AC01-FORGED-1',
            dispatchId: 't02-d1'
          })
        ).status
      ).toBe(403)
      expect(
        (
          await mcpCall(toolsD3, {
            tool: 'write',
            content: 'T02-AC01-FORGED-2',
            runId: 'run-t02-r1'
          })
        ).status
      ).toBe(403)
      expect(
        (
          await mcpCall(
            toolsD3,
            { tool: 'write', content: 'T02-AC01-FORGED-3' },
            { 'x-orca-memory-dispatch-id': 't02-d1', 'x-orca-memory-run-id': 'run-t02-r1' }
          )
        ).status
      ).toBe(403)

      const calls = value.upstream.calls.filter((call) =>
        /T02-AC01-(D1|D2|D3)/.test(JSON.stringify(call.body))
      )
      expect(calls).toHaveLength(3)
      expect(calls.map((call) => call.scope)).toMatchObject([
        {
          botId: 'bot-a',
          projectKey,
          worktreeId: 'W1',
          runId: 'run-t02-r1',
          dispatchId: 't02-d1',
          caller: { kind: 'worker', id: sessionId }
        },
        {
          botId: 'bot-a',
          projectKey,
          worktreeId: 'W1',
          runId: 'run-t02-r1',
          dispatchId: 't02-d2',
          caller: { kind: 'worker', id: sessionId }
        },
        {
          botId: 'bot-a',
          projectKey,
          worktreeId: 'W1',
          runId: 'run-t02-r2',
          dispatchId: 't02-d3',
          caller: { kind: 'worker', id: sessionId }
        }
      ])
      expect(calls.every((call) => call.scope.worktreeId === 'W1')).toBe(true)
      expect(
        value.upstream.calls.every((call) => !JSON.stringify(call.body).includes('T02-AC01-FORGED'))
      ).toBe(true)
      expect(
        value.upstream.calls.every((call) => !JSON.stringify(call.body).includes('T02-AC01-OLD'))
      ).toBe(true)
    })
  })
}
