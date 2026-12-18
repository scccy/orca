import { expect, it } from 'vitest'
import { S08_PATHS, bindS08Path, seedS08Paths, type S08Harness } from './worker-memory-s08-fixtures'
import { mcpCall, userMessage } from './worker-memory-test-support'

export function registerS08T01Ac03Cases(
  harness: (options?: { defaultActorId?: string }) => Promise<S08Harness>
): void {
  it('S08/T01-AC03 keeps legacy plugins and worktree-less sessions working without fabricating worktree identity', async () => {
    const value = await harness()
    const projectKey = (
      await value.service.scopeResolver.resolveProjectKeyForDirectory(value.sharedDir)
    ).projectKey
    value.provider.onSessionStart = undefined
    value.provider.onSessionEnd = undefined
    value.provider.beforeTurn = undefined
    value.provider.afterTurn = undefined
    const codexBinding = await value.service.bindWorkerMemory({
      sessionId: 's08-legacy-codex',
      dispatchId: 'dispatch-a',
      botId: 'bot-a',
      kind: 'structured',
      agent: 'codex',
      launchDirectory: value.sharedDir
    })
    const codexTools = await value.service.resolveWorkerMemoryTools({
      binding: codexBinding,
      provider: 'codex',
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir
    })
    const marker = 's08-legacy-topic-marker'
    expect((await mcpCall(codexTools, { tool: 'write', content: marker })).status).toBe(200)
    const dshBinding = await value.service.bindWorkerMemory({
      sessionId: 's08-legacy-dsh',
      dispatchId: 'dispatch-a',
      botId: 'bot-a',
      kind: 'terminal',
      agent: 'dsh',
      terminalHandle: 'term-s08-legacy',
      launchDirectory: value.sharedDir
    })
    value.setIncarnation('term-s08-legacy')
    const dshTools = await value.service.resolveWorkerMemoryTools({
      binding: dshBinding,
      provider: 'dsh',
      workspaceId: value.sharedDir,
      launchDirectory: value.sharedDir
    })
    value.service.activateWorkerTerminalMemoryChannel('term-s08-legacy')
    expect((await mcpCall(dshTools, { tool: 'recall', query: marker })).status).toBe(200)
    const calls = value.upstream.calls.filter((call) => JSON.stringify(call.body).includes(marker))
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(call.botId).toBe('bot-a')
      expect(call.scope).toMatchObject({
        botId: 'bot-a',
        projectKey,
        runId: 'run-a',
        dispatchId: 'dispatch-a',
        permissions: {
          botPrivate: 'rw',
          botProject: 'rw',
          projectShared: 'ro',
          sessionScratch: 'rw'
        }
      })
      expect(call.scope.worktreeId).toBeUndefined()
      expect(call.headers['x-orca-memory-worktree-id']).toBeUndefined()
      expect(call.scope.caller).toEqual({
        kind: 'worker',
        id: call.sessionId
      })
    }
    expect(calls.some((call) => call.scope.worktreeId !== undefined)).toBe(false)
  })

  it('S08/T01-AC03 manual policy blocks automatic writes while explicit Codex/DSH tools keep valid dispatch identity', async () => {
    const value = await harness({ defaultActorId: 'user-owner' })
    seedS08Paths(value)
    const botA = value.bots.find((bot) => bot.id === 'bot-a')!
    botA.externalMemory = { ...botA.externalMemory!, autoInjectMode: 'manual' }
    const { sessionId, tools } = await bindS08Path(value, S08_PATHS[0]!)
    expect(
      await value.service.coordinator.beforeTurnRecall({
        sessionId,
        workspaceId: 'W1',
        launchDirectory: value.sharedDir,
        message: userMessage('s08-manual-topic')
      })
    ).toBeNull()
    await value.service.coordinator.afterTurnRetain({
      sessionId,
      workspaceId: 'W1',
      launchDirectory: value.sharedDir,
      turnId: 'turn-s08-manual',
      messages: [{ role: 'user', text: 's08-manual-topic' }]
    })
    expect(value.state.beforeTurn).toEqual([])
    expect(value.state.afterTurn).toEqual([])
    expect(value.state.directWrite).toBe(0)
    expect((await mcpCall(tools, { tool: 'write', content: 's08-manual-marker' })).status).toBe(200)
    const dsh = await bindS08Path(value, S08_PATHS[3]!)
    expect((await mcpCall(dsh.tools, { tool: 'recall', query: 's08-manual-marker' })).status).toBe(
      200
    )
    const calls = value.upstream.calls.filter((call) =>
      JSON.stringify(call.body).includes('s08-manual-marker')
    )
    expect(calls).toHaveLength(2)
    expect(calls[0]!.scope).toMatchObject({
      botId: 'bot-a',
      worktreeId: 'W1',
      runId: 'run-s08-w1',
      dispatchId: 's08-w1-codex',
      caller: { kind: 'worker', id: sessionId }
    })
    expect(calls[0]!.headers['x-orca-memory-worktree-id']).toBe('W1')
    expect(calls[1]!.scope).toMatchObject({
      botId: 'bot-a',
      worktreeId: 'W2',
      runId: 'run-s08-w2',
      dispatchId: 's08-w2-dsh',
      caller: { kind: 'worker', id: dsh.sessionId }
    })
  })
}
