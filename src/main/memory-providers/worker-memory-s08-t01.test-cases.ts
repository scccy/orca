import { describe, expect, it } from 'vitest'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { mergeSessionMemoryTools } from './memory-session-wiring'
import { S08_PATHS, bindS08Path, seedS08Paths, type S08Harness } from './worker-memory-s08-fixtures'
import { mcpCall, userMessage } from './worker-memory-test-support'

export function registerS08T01Cases(
  harness: (options?: { defaultActorId?: string }) => Promise<S08Harness>
): void {
  describe('S08 T01 dispatch identity', () => {
    it('S08/T01-AC01 delivers the same Bot, project, worktree, run, and dispatch identity through structured and terminal Codex/DSH paths, Hook and MCP', async () => {
      const value = await harness()
      seedS08Paths(value)
      const projectKey = (
        await value.service.scopeResolver.resolveProjectKeyForDirectory(value.sharedDir)
      ).projectKey
      for (const path of S08_PATHS) {
        const { sessionId, tools } = await bindS08Path(value, path)
        const marker = `s08-t01-ac01-${path.key}`
        expect((await mcpCall(tools, { tool: 'write', content: marker })).status).toBe(200)
        expect((await mcpCall(tools, { tool: 'recall', query: marker })).status).toBe(200)
        const calls = value.upstream.calls.filter((call) =>
          JSON.stringify(call.body).includes(marker)
        )
        expect(calls).toHaveLength(2)
        const startCtx = value.state.ctxs.find(
          (entry) =>
            entry.stage === 'start' &&
            entry.ctx.sessionId === sessionId &&
            entry.ctx.sessionRole === 'worker-dispatch'
        )?.ctx
        expect(startCtx).toBeDefined()
        expect(startCtx).toMatchObject({
          botId: 'bot-a',
          projectKey,
          worktreeId: path.worktreeId,
          runId: path.runId,
          dispatchId: path.dispatchId,
          caller: { kind: 'worker', id: sessionId }
        })
        if (path.kind === 'structured') {
          const recalled = await value.service.coordinator.beforeTurnRecall({
            sessionId,
            workspaceId: path.worktreeId,
            launchDirectory: value.sharedDir,
            message: userMessage(marker)
          })
          expect(recalled).toContain('auto-inject:bot-a')
        }
        const hookCtx = value.state.ctxs.findLast(
          (entry) => entry.ctx.sessionId === sessionId && entry.stage !== 'mcpConfig'
        )?.ctx
        expect(hookCtx).toEqual(startCtx)
        for (const call of calls) {
          expect(call.botId).toBe('bot-a')
          expect(call.sessionId).toBe(sessionId)
          expect(call.role).toBe('worker-dispatch')
          expect(call.scope).toEqual(hookCtx)
          expect(call.scope).toMatchObject({
            botId: 'bot-a',
            botName: 'Bot Alpha',
            projectKey,
            worktreeId: path.worktreeId,
            runId: path.runId,
            dispatchId: path.dispatchId,
            sessionId,
            sessionRole: 'worker-dispatch',
            caller: { kind: 'worker', id: sessionId },
            permissions: {
              botPrivate: 'rw',
              botProject: 'rw',
              projectShared: 'ro',
              sessionScratch: 'rw'
            }
          })
          expect(call.headers).toMatchObject({
            'x-orca-memory-bot-id': 'bot-a',
            'x-orca-memory-session-id': sessionId,
            'x-orca-memory-session-role': 'worker-dispatch',
            'x-orca-memory-project-key': projectKey,
            'x-orca-memory-worktree-id': encodeURIComponent(path.worktreeId),
            'x-orca-memory-run-id': encodeURIComponent(path.runId),
            'x-orca-memory-dispatch-id': encodeURIComponent(path.dispatchId),
            'x-orca-memory-caller-kind': 'worker',
            'x-orca-memory-caller-id': encodeURIComponent(sessionId)
          })
        }
      }
    })

    it('S08/T01-AC02 rejects spoofed identity parameters, headers, and unbound sessions with zero forwarding, then allows the trusted W1 control', async () => {
      const value = await harness()
      seedS08Paths(value)
      const projectKey = (
        await value.service.scopeResolver.resolveProjectKeyForDirectory(value.sharedDir)
      ).projectKey
      value.db.exec(`
        INSERT INTO worker_dispatches VALUES ('dispatch-a', 'W1', 1), ('dispatch-a2', 'W2', 5);
      `)
      const w1 = await value.service.bindWorkerMemory({
        sessionId: 's08-w1-worker',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'structured',
        agent: 'codex',
        worktreeId: 'W1',
        launchDirectory: value.sharedDir
      })
      const w1Tools = await value.service.resolveWorkerMemoryTools({
        binding: w1,
        provider: 'codex',
        workspaceId: 'W1',
        launchDirectory: value.sharedDir
      })
      const w2 = await value.service.bindWorkerMemory({
        sessionId: 's08-w2-worker',
        dispatchId: 'dispatch-a2',
        botId: 'bot-a',
        kind: 'structured',
        agent: 'dsh',
        worktreeId: 'W2',
        launchDirectory: value.sharedDir
      })
      const w2Tools = await value.service.resolveWorkerMemoryTools({
        binding: w2,
        provider: 'dsh',
        workspaceId: 'W2',
        launchDirectory: value.sharedDir
      })
      const callsBefore = value.upstream.calls.length
      const spoofParams: Record<string, unknown>[] = [
        { tool: 'write', content: 'spoof-dispatch', dispatchId: 'dispatch-a2' },
        { tool: 'write', content: 'spoof-run', runId: 'run-b' },
        { tool: 'write', content: 'spoof-worktree', worktreeId: 'W2' },
        { tool: 'write', content: 'spoof-caller', caller: { kind: 'bot', id: 'bot-b' } },
        { tool: 'write', content: 'spoof-actor', actorId: 'owner' },
        { tool: 'write', content: 'spoof-nested', metadata: { dispatchId: 'dispatch-a2' } }
      ]
      for (const body of spoofParams) {
        expect((await mcpCall(w1Tools, body)).status).toBe(403)
      }
      const spoofHeaders: Record<string, string>[] = [
        { 'x-orca-memory-bot-id': 'bot-b' },
        { 'x-orca-memory-dispatch-id': encodeURIComponent('dispatch-a2') },
        { 'x-orca-memory-run-id': encodeURIComponent('run-b') },
        { 'x-orca-memory-worktree-id': encodeURIComponent('W2') },
        { 'x-orca-memory-caller-kind': 'bot' },
        { 'x-orca-memory-caller-id': encodeURIComponent('bot-b') },
        { 'x-orca-memory-scope': JSON.stringify({ botId: 'bot-b', dispatchId: 'dispatch-a2' }) },
        { 'x-orca-memory-actor-id': 'user-owner' }
      ]
      for (const headers of spoofHeaders) {
        expect(
          (await mcpCall(w1Tools, { tool: 'write', content: 'spoof-header' }, headers)).status
        ).toBe(403)
      }
      expect(
        (
          await mcpCall(
            w2Tools,
            { tool: 'write', content: 'spoof-cross-worktree' },
            {
              'x-orca-memory-bot-id': 'bot-a',
              'x-orca-memory-dispatch-id': encodeURIComponent('dispatch-a'),
              'x-orca-memory-worktree-id': encodeURIComponent('W1'),
              'x-orca-memory-caller-id': encodeURIComponent('s08-w1-worker')
            }
          )
        ).status
      ).toBe(403)
      await expect(
        value.service.bindWorkerMemory({
          sessionId: 's08-cross-bot-worker',
          dispatchId: 'dispatch-a',
          botId: 'bot-b',
          kind: 'structured',
          agent: 'codex',
          worktreeId: 'W1'
        })
      ).rejects.toThrow('Worker memory binding bot does not match trusted dispatch identity')
      const unboundTools = await mergeSessionMemoryTools(
        value.service.coordinator,
        agentSessionRecordFixture({
          sessionId: 's08-unbound-session',
          provider: 'codex',
          location: { workspaceId: value.sharedDir }
        }),
        value.sharedDir,
        SessionMcpTools.none,
        { relays: false }
      )
      expect(unboundTools.servers).toEqual([])
      expect(
        await value.service.coordinator.resolveSessionScope({
          sessionId: 's08-unbound-session',
          workspaceId: value.sharedDir,
          launchDirectory: value.sharedDir
        })
      ).toBeNull()
      expect(value.upstream.calls.length).toBe(callsBefore)
      expect(
        value.upstream.calls.some((call) => JSON.stringify(call.body).includes('spoof-'))
      ).toBe(false)
      expect((await mcpCall(w1Tools, { tool: 'write', content: 'legal-w1-control' })).status).toBe(
        200
      )
      expect((await mcpCall(w1Tools, { tool: 'recall', query: 'legal-w1-control' })).status).toBe(
        200
      )
      const legalCalls = value.upstream.calls.filter((call) =>
        JSON.stringify(call.body).includes('legal-w1-control')
      )
      expect(legalCalls).toHaveLength(2)
      for (const call of legalCalls) {
        expect(call.scope).toMatchObject({
          botId: 'bot-a',
          projectKey,
          worktreeId: 'W1',
          runId: 'run-a',
          dispatchId: 'dispatch-a',
          caller: { kind: 'worker', id: 's08-w1-worker' }
        })
        expect(JSON.stringify(call)).not.toContain('bot-b')
        expect(JSON.stringify(call)).not.toContain('dispatch-a2')
        expect(JSON.stringify(call)).not.toContain('spoof-')
      }
    })

    it('S08/T01-AC01 encodes non-ASCII and colon dispatch identifiers safely in scope JSON and mirror headers', async () => {
      const value = await harness()
      const dispatchId = 's08-dispatch:测试-1'
      const runId = 'run-s08:测试'
      const worktreeId = 'W-测试:1'
      const sessionId = 's08-enc-worker'
      value.db
        .prepare('INSERT INTO runs (id, coordinator_orca_session_id) VALUES (?, ?)')
        .run(runId, 'chat-bot-a')
      value.db
        .prepare(
          'INSERT INTO dispatch_contexts (id, run_id, creator_orca_session_id, assignee_orca_session_id, created_at, status) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(dispatchId, runId, 'chat-bot-a', sessionId, 99, 'dispatched')
      value.db
        .prepare(
          'INSERT INTO worker_dispatches (dispatch_id, worktree_id, created_at) VALUES (?, ?, ?)'
        )
        .run(dispatchId, worktreeId, 99)
      const binding = await value.service.bindWorkerMemory({
        sessionId,
        dispatchId,
        botId: value.service.resolveDispatchBotId(dispatchId),
        kind: 'structured',
        agent: 'codex',
        worktreeId,
        launchDirectory: value.sharedDir
      })
      const tools = await value.service.resolveWorkerMemoryTools({
        binding,
        provider: 'codex',
        workspaceId: worktreeId,
        launchDirectory: value.sharedDir
      })
      expect((await mcpCall(tools, { tool: 'write', content: 's08-encoding-marker' })).status).toBe(
        200
      )
      const call = value.upstream.calls.find((entry) =>
        JSON.stringify(entry.body).includes('s08-encoding-marker')
      )
      expect(call).toBeDefined()
      if (!call) {
        return
      }
      expect(call.scope).toMatchObject({
        worktreeId,
        runId,
        dispatchId,
        caller: { kind: 'worker', id: sessionId }
      })
      expect(call.headers).toMatchObject({
        'x-orca-memory-worktree-id': encodeURIComponent(worktreeId),
        'x-orca-memory-run-id': encodeURIComponent(runId),
        'x-orca-memory-dispatch-id': encodeURIComponent(dispatchId),
        'x-orca-memory-caller-kind': 'worker',
        'x-orca-memory-caller-id': encodeURIComponent(sessionId)
      })
      const rawScope = call.headers['x-orca-memory-scope'] ?? ''
      expect(rawScope).toMatch(/^[\x20-\x7e]*$/)
      expect(rawScope).toContain('\\u')
      expect(JSON.parse(rawScope)).toEqual(call.scope)
    })
  })
}
