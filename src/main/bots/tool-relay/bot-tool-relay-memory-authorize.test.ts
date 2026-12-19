import { describe, expect, it } from 'vitest'
import type {
  MemoryMcpToolOperation,
  MemoryScopeContext
} from '../../../shared/memory-providers/memory-provider-schemas'
import { RelayRefusal } from './bot-tool-relay-requests'
import { authorizeMcpBody } from './bot-tool-relay-memory-authorize'

function scope(
  permissions: MemoryScopeContext['permissions'],
  sessionRole: MemoryScopeContext['sessionRole'] = 'bot-chat'
): MemoryScopeContext {
  return {
    botId: 'bot-a',
    botName: 'Alpha',
    actorId: 'owner',
    sessionId: 'session-a',
    lineageRootId: 'session-a',
    sessionRole,
    permissions
  }
}

function body(toolName: string, args: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: toolName, arguments: args }
    })
  )
}

function refusalStatus(run: () => void): { status: number; message: string } {
  try {
    run()
  } catch (error) {
    if (error instanceof RelayRefusal) {
      return { status: error.status, message: error.message }
    }
    throw error
  }
  throw new Error('Expected RelayRefusal')
}

describe('memory relay management tool refusal', () => {
  const rwScope = scope({
    botPrivate: 'rw',
    botProject: 'rw',
    projectShared: 'ro',
    sessionScratch: 'rw'
  })

  it('rejects management tools for bot and worker scopes even with explicit tool operations', () => {
    const workerScope = scope(
      { botPrivate: 'rw', botProject: 'rw', projectShared: 'ro', sessionScratch: 'rw' },
      'worker-dispatch'
    )
    const operations: MemoryMcpToolOperation[] = [
      { name: 'delete_document', access: 'write', scope: 'botPrivate' },
      { name: 'list_documents', access: 'read', scope: 'projectShared' },
      { name: 'get_document', access: 'read', scope: 'projectShared' },
      { name: 'create_document', access: 'write', scope: 'botProject' },
      { name: 'update_document', access: 'write', scope: 'botProject' },
      { name: 'bind_kb', access: 'write', scope: 'botProject' },
      { name: 'unbind_kb', access: 'write', scope: 'botProject' }
    ]
    for (const current of [rwScope, workerScope]) {
      for (const name of [
        'delete_document',
        'list_documents',
        'get_document',
        'create_document',
        'update_document',
        'bind_kb',
        'unbind_kb'
      ]) {
        for (const toolOperations of [undefined, operations]) {
          const refusal = refusalStatus(() => authorizeMcpBody(body(name), current, toolOperations))
          expect(refusal).toEqual({
            status: 403,
            message: 'Memory management operations are not available to bot or worker memory tools.'
          })
        }
      }
    }
  })

  it('keeps recall/write enforcement and explicit toolOperations behavior unchanged', () => {
    authorizeMcpBody(body('recall', { query: 'topic' }), rwScope)
    authorizeMcpBody(body('write', { content: 'note' }), rwScope)
    const explicitRead: MemoryMcpToolOperation[] = [
      { name: 'recall', access: 'read', scope: 'projectShared' }
    ]
    authorizeMcpBody(body('recall', { query: 'topic' }), rwScope, explicitRead)
    const sharedWrite: MemoryMcpToolOperation[] = [
      { name: 'write', access: 'write', scope: 'projectShared' }
    ]
    expect(refusalStatus(() => authorizeMcpBody(body('write'), rwScope, sharedWrite))).toEqual({
      status: 403,
      message: 'Memory tool operation is not permitted for this scope.'
    })
    expect(refusalStatus(() => authorizeMcpBody(body('recall'), rwScope, []))).toEqual({
      status: 403,
      message: 'Memory tool operation is not allowed.'
    })
  })

  it('allows a plugin-declared experience.discard for the main bot verifier and enforces its scope', () => {
    const operations: MemoryMcpToolOperation[] = [
      { name: 'experience.discard', access: 'write', scope: 'botPrivate' }
    ]
    authorizeMcpBody(body('experience.discard', { documentId: 'doc-1' }), rwScope, operations)
    const humanScope = scope({
      botPrivate: 'none',
      botProject: 'none',
      projectShared: 'ro',
      sessionScratch: 'none'
    })
    expect(
      refusalStatus(() =>
        authorizeMcpBody(
          body('experience.discard', { documentId: 'doc-1' }),
          humanScope,
          operations
        )
      )
    ).toEqual({
      status: 403,
      message: 'Memory tool operation is not permitted for this scope.'
    })
  })
})

describe('memory relay MCP protocol method allowlist', () => {
  const rwScope = scope({
    botPrivate: 'rw',
    botProject: 'rw',
    projectShared: 'ro',
    sessionScratch: 'rw'
  })

  function rpc(method: string, params?: Record<string, unknown>): Buffer {
    return Buffer.from(
      JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) })
    )
  }

  it('lets server/discover probes through for MCP version negotiation', () => {
    authorizeMcpBody(rpc('server/discover', { protocolVersions: ['2025-06-18'] }), rwScope)
    authorizeMcpBody(rpc('initialize'), rwScope)
  })

  it('still refuses unknown methods and forbidden tool calls', () => {
    expect(refusalStatus(() => authorizeMcpBody(rpc('server/unknown'), rwScope))).toEqual({
      status: 403,
      message: 'Unsupported memory MCP request.'
    })
    expect(
      refusalStatus(() => authorizeMcpBody(rpc('resources/read', { uri: 'memory://x' }), rwScope))
    ).toEqual({
      status: 403,
      message: 'Unsupported memory MCP request.'
    })
    expect(refusalStatus(() => authorizeMcpBody(body('unknown_tool'), rwScope))).toEqual({
      status: 403,
      message: 'Memory tool operation is not allowed.'
    })
    expect(
      refusalStatus(() => authorizeMcpBody(body('recall', { bankId: 'other-bank' }), rwScope))
    ).toEqual({
      status: 403,
      message:
        'Memory tool call cannot override bot, bank, project, knowledge base, or session identity.'
    })
    for (const forbidden of [{ branch: 'main' }, { isMainWorktree: true }]) {
      expect(refusalStatus(() => authorizeMcpBody(body('recall', forbidden), rwScope))).toEqual({
        status: 403,
        message:
          'Memory tool call cannot override bot, bank, project, knowledge base, or session identity.'
      })
    }
  })
})
