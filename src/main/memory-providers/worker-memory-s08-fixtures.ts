import { randomUUID } from 'node:crypto'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { prepareWorkerTerminalMemoryLaunch } from '../runtime/terminal/launch/worker-terminal-launch-memory'
import { mergeSessionMemoryTools } from './memory-session-wiring'
import type { setupHarness } from './worker-memory-test-harness'

export type S08Harness = Awaited<ReturnType<typeof setupHarness>>

export type S08Path = {
  key: string
  kind: 'structured' | 'terminal'
  agent: 'codex' | 'dsh'
  worktreeId: string
  runId: string
  dispatchId: string
}

export const S08_PATHS: S08Path[] = [
  {
    key: 'structured-codex',
    kind: 'structured',
    agent: 'codex',
    worktreeId: 'W1',
    runId: 'run-s08-w1',
    dispatchId: 's08-w1-codex'
  },
  {
    key: 'terminal-dsh',
    kind: 'terminal',
    agent: 'dsh',
    worktreeId: 'W1',
    runId: 'run-s08-w1',
    dispatchId: 's08-w1-dsh'
  },
  {
    key: 'terminal-codex',
    kind: 'terminal',
    agent: 'codex',
    worktreeId: 'W2',
    runId: 'run-s08-w2',
    dispatchId: 's08-w2-codex'
  },
  {
    key: 'structured-dsh',
    kind: 'structured',
    agent: 'dsh',
    worktreeId: 'W2',
    runId: 'run-s08-w2',
    dispatchId: 's08-w2-dsh'
  }
]

export function seedS08Paths(value: S08Harness): void {
  value.db.exec(`
    INSERT INTO runs VALUES ('run-s08-w1', 'chat-bot-a'), ('run-s08-w2', 'chat-bot-a');
    INSERT INTO dispatch_contexts VALUES
      ('s08-w1-codex', 'run-s08-w1', 'chat-bot-a', 's08-worker-structured-codex', 10, 'dispatched'),
      ('s08-w1-dsh', 'run-s08-w1', 'chat-bot-a', 's08-worker-terminal-dsh', 11, 'dispatched'),
      ('s08-w2-codex', 'run-s08-w2', 'chat-bot-a', 's08-worker-terminal-codex', 12, 'dispatched'),
      ('s08-w2-dsh', 'run-s08-w2', 'chat-bot-a', 's08-worker-structured-dsh', 13, 'dispatched');
    INSERT INTO worker_dispatches VALUES
      ('s08-w1-codex', 'W1', 10),
      ('s08-w1-dsh', 'W1', 11),
      ('s08-w2-codex', 'W2', 12),
      ('s08-w2-dsh', 'W2', 13);
  `)
}

export async function bindS08Path(
  value: S08Harness,
  path: S08Path
): Promise<{ sessionId: string; tools: SessionMcpTools }> {
  const botId = value.service.resolveDispatchBotId(path.dispatchId)
  if (path.kind === 'structured') {
    const sessionId = `s08-${path.key}`
    await value.service.bindWorkerMemory({
      sessionId,
      dispatchId: path.dispatchId,
      botId,
      kind: 'structured',
      agent: path.agent,
      worktreeId: path.worktreeId,
      launchDirectory: value.sharedDir
    })
    const tools = await mergeSessionMemoryTools(
      value.service.coordinator,
      agentSessionRecordFixture({
        sessionId,
        provider: path.agent,
        location: { workspaceId: path.worktreeId }
      }),
      value.sharedDir,
      SessionMcpTools.none,
      { relays: false }
    )
    return { sessionId, tools }
  }
  const handle = `term-s08-${path.key}`
  const launch = await prepareWorkerTerminalMemoryLaunch({
    memoryProviders: value.service,
    binding: {
      dispatchId: path.dispatchId,
      sessionId: `terminal-worker:${path.dispatchId}:${randomUUID()}`,
      botId
    },
    preAllocatedHandle: handle,
    agent: path.agent,
    workspaceId: path.worktreeId,
    cwd: value.sharedDir,
    launchCwd: value.sharedDir
  })
  value.setIncarnation(handle)
  const tools = await launch.refreshTools()
  if (!tools) {
    throw new Error('terminal memory tools were not resolved')
  }
  value.service.activateWorkerTerminalMemoryChannel(handle)
  return { sessionId: launch.sessionId, tools }
}

export function seedT02Dispatches(value: S08Harness): void {
  value.db.exec(`
    INSERT INTO runs VALUES ('run-t02-r1', 'chat-bot-a'), ('run-t02-r2', 'chat-bot-a');
    INSERT INTO dispatch_contexts VALUES
      ('t02-d1', 'run-t02-r1', 'chat-bot-a', 't02-worker', 20, 'dispatched'),
      ('t02-d2', 'run-t02-r1', 'chat-bot-a', 't02-worker', 21, 'dispatched'),
      ('t02-d3', 'run-t02-r2', 'chat-bot-a', 't02-worker', 22, 'dispatched');
    INSERT INTO worker_dispatches VALUES
      ('t02-d1', 'W1', 20),
      ('t02-d2', 'W1', 21),
      ('t02-d3', 'W1', 22);
  `)
}

export async function bindT02Structured(value: S08Harness, sessionId: string, dispatchId: string) {
  await value.service.bindWorkerMemory({
    sessionId,
    dispatchId,
    botId: 'bot-a',
    kind: 'structured',
    agent: 'codex',
    worktreeId: 'W1',
    launchDirectory: value.sharedDir
  })
  return mergeSessionMemoryTools(
    value.service.coordinator,
    agentSessionRecordFixture({
      sessionId,
      provider: 'codex',
      location: { workspaceId: 'W1' }
    }),
    value.sharedDir,
    SessionMcpTools.none,
    { relays: false }
  )
}
