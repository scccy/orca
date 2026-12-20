import { expect, it } from 'vitest'
import {
  MemoryAfterTurnInputSchema,
  MemoryScopeContextSchema,
  MemoryWriteInputSchema,
  type MemoryScopeContext
} from '../../shared/memory-providers/memory-provider-schemas'
import type { MemoryProviderResolvedAuth } from '../../shared/memory-providers/memory-provider-interface'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { mergeSessionMemoryTools } from './memory-session-wiring'
import { bindT02Structured, seedT02Dispatches } from './worker-memory-s08-fixtures'
import { mcpCall } from './worker-memory-test-support'
import {
  bearer,
  EXTRA_TOOLS,
  FIVE_TOOL_OPERATIONS,
  urlServer,
  type HarnessFactory
} from './worker-memory-s08-mcp-contract.test-fixture'

export function registerMcpScopeCases(harness: HarnessFactory): void {
  it('S08/T02-AC03 keeps an existing tool server beside the single memory relay server and passes the same trusted scope shape to active MCP writes, afterTurn and direct provider writes', async () => {
    const value = await harness({
      defaultActorId: 'contract-actor',
      toolOperations: FIVE_TOOL_OPERATIONS,
      extraTools: EXTRA_TOOLS
    })
    const projectKey = (
      await value.service.scopeResolver.resolveProjectKeyForDirectory(value.sharedDir)
    ).projectKey
    value.state.kbLinks = new Set()
    await value.provider.sharedKnowledge!.linkBotToProjectKB({
      botId: 'bot-a',
      projectKey,
      permission: 'rw'
    })
    value.bots[0]!.externalMemory!.linkedProjectKeys = [projectKey]
    seedT02Dispatches(value)
    const workerTools = await bindT02Structured(value, 's08-contract-worker', 't02-d1')
    expect(
      (await mcpCall(workerTools, { tool: 'write', content: 'S08-CONTRACT-WORKER-WRITE' })).status
    ).toBe(200)
    const workerMcpCtx = MemoryScopeContextSchema.parse(value.upstream.calls.at(-1)!.scope)
    expect(workerMcpCtx).toMatchObject({
      botId: 'bot-a',
      botName: 'Bot Alpha',
      actorId: 'contract-actor',
      projectKey,
      projectName: 'Alpha',
      worktreeId: 'W1',
      runId: 'run-t02-r1',
      dispatchId: 't02-d1',
      sessionId: 's08-contract-worker',
      lineageRootId: 's08-contract-worker',
      sessionRole: 'worker-dispatch',
      caller: { kind: 'worker', id: 's08-contract-worker' },
      permissions: { botPrivate: 'rw', botProject: 'rw', projectShared: 'ro', sessionScratch: 'rw' }
    })
    expect(typeof workerMcpCtx.repoRoot).toBe('string')
    expect(Object.keys(workerMcpCtx).sort()).toEqual(
      [
        'actorId',
        'botId',
        'botName',
        'caller',
        'dispatchId',
        'lineageRootId',
        'permissions',
        'projectKey',
        'projectName',
        'repoRoot',
        'runId',
        'sessionId',
        'sessionRole',
        'worktreeId'
      ].sort()
    )

    const afterTurnAuths: (MemoryProviderResolvedAuth | undefined)[] = []
    const originalAfterTurn = value.provider.afterTurn
    value.provider.afterTurn = async (input) => {
      afterTurnAuths.push(input.auth)
      await originalAfterTurn?.(input)
    }
    const workerUserMessage = { role: 'user' as const, text: 'S08-CONTRACT-WORKER-TURN' }
    await value.service.coordinator.afterTurnRetain({
      sessionId: 's08-contract-worker',
      workspaceId: 'W1',
      launchDirectory: value.sharedDir,
      turnId: 's08-contract-worker-turn',
      messages: [workerUserMessage]
    })
    const workerAfterCtx = value.state.ctxs.findLast((entry) => entry.stage === 'afterTurn')!.ctx
    expect(workerAfterCtx).toEqual(workerMcpCtx)
    expect(afterTurnAuths.at(-1)?.botConfig).toEqual({ bank_id: 'bank-bot-a' })
    expect(
      MemoryAfterTurnInputSchema.parse({
        ctx: workerAfterCtx,
        turnId: 's08-contract-worker-turn',
        messages: [workerUserMessage]
      }).ctx
    ).toEqual(workerMcpCtx)

    const baseTools = SessionMcpTools.none.withAppendedServer(
      {
        name: 'existing-host',
        url: 'http://127.0.0.1:9/existing',
        transport: 'http',
        headers: {}
      },
      {},
      {}
    )
    const chatTools = await mergeSessionMemoryTools(
      value.service.coordinator,
      agentSessionRecordFixture({
        sessionId: 'chat-bot-a',
        provider: 'codex',
        location: { workspaceId: folderWorkspaceKey('ws-alpha') }
      }),
      value.sharedDir,
      baseTools,
      { relays: false }
    )
    expect(chatTools.servers.map((server) => server.name)).toEqual([
      'existing-host',
      'memory-fake-mem'
    ])
    expect(
      chatTools.servers.filter((server) => 'url' in server && server.url.includes('/memory-mcp/'))
        .length
    ).toBe(1)
    const chatServer = urlServer(chatTools, 'memory-fake-mem')
    const chatWrite = await fetch(chatServer.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: bearer(chatTools, chatServer)
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: { name: 'write', arguments: { content: 'S08-CONTRACT-CHAT-WRITE' } }
      })
    })
    expect(chatWrite.status).toBe(200)
    const chatMcpCtx = MemoryScopeContextSchema.parse(value.upstream.calls.at(-1)!.scope)
    expect(chatMcpCtx).toMatchObject({
      botId: 'bot-a',
      botName: 'Bot Alpha',
      actorId: 'contract-actor',
      projectKey,
      projectName: 'Alpha',
      sessionId: 'chat-bot-a',
      lineageRootId: 'chat-bot-a',
      sessionRole: 'bot-chat',
      caller: { kind: 'bot', id: 'bot-a' },
      permissions: { botPrivate: 'rw', botProject: 'rw', projectShared: 'ro', sessionScratch: 'rw' }
    })
    expect(chatMcpCtx.worktreeId).toBeUndefined()
    expect(chatMcpCtx.runId).toBeUndefined()
    expect(chatMcpCtx.dispatchId).toBeUndefined()
    expect(Object.keys(chatMcpCtx).sort()).toEqual(
      [
        'actorId',
        'botId',
        'botName',
        'caller',
        'chatVisibility',
        'isSharedChannel',
        'lineageRootId',
        'permissions',
        'projectKey',
        'projectName',
        'repoRoot',
        'sessionId',
        'sessionRole'
      ].sort()
    )
    const chatUserMessage = { role: 'user' as const, text: 'S08-CONTRACT-CHAT-TURN' }
    await value.service.coordinator.afterTurnRetain({
      sessionId: 'chat-bot-a',
      workspaceId: folderWorkspaceKey('ws-alpha'),
      launchDirectory: value.sharedDir,
      turnId: 's08-contract-chat-turn',
      messages: [chatUserMessage]
    })
    const chatAfterCtx = value.state.ctxs.findLast((entry) => entry.stage === 'afterTurn')!.ctx
    expect(chatAfterCtx).toEqual(chatMcpCtx)
    expect(afterTurnAuths.at(-1)?.botConfig).toEqual({ bank_id: 'bank-bot-a' })
    expect(
      MemoryAfterTurnInputSchema.parse({
        ctx: chatAfterCtx,
        turnId: 's08-contract-chat-turn',
        messages: [chatUserMessage]
      }).ctx
    ).toEqual(chatMcpCtx)

    const migrationCtx = (await value.service.resolveBotScope({ botId: 'bot-a' })).ctx
    expect(migrationCtx).toMatchObject({
      botId: 'bot-a',
      botName: 'Bot Alpha',
      actorId: 'contract-actor',
      projectKey,
      projectName: 'Alpha',
      sessionId: 'rpc:bot-a',
      lineageRootId: 'rpc:bot-a',
      sessionRole: 'bot-chat',
      permissions: { botPrivate: 'rw', botProject: 'rw', projectShared: 'ro', sessionScratch: 'rw' }
    })
    expect(migrationCtx.caller).toBeUndefined()
    expect(migrationCtx.worktreeId).toBeUndefined()
    expect(migrationCtx.runId).toBeUndefined()
    expect(migrationCtx.dispatchId).toBeUndefined()
    const writeCtxs: MemoryScopeContext[] = []
    const originalWrite = value.provider.write
    value.provider.write = async (input) => {
      writeCtxs.push(input.ctx)
      return originalWrite(input)
    }
    const migrationWrite = {
      ctx: migrationCtx,
      content: 'S08-CONTRACT-MIGRATION-WRITE'
    }
    expect(MemoryWriteInputSchema.parse(migrationWrite).ctx).toEqual(migrationCtx)
    await value.provider.write(migrationWrite)
    expect(writeCtxs).toEqual([migrationCtx])
  })
}
