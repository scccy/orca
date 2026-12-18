import type { MemoryMcpToolOperation } from '../../shared/memory-providers/memory-provider-schemas'
import type { BotToolServer } from '../../shared/bot-tools'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { S08Harness } from './worker-memory-s08-fixtures'
import { parseJsonRecord, resolveAuth } from './worker-memory-test-support'
import type { setupHarness } from './worker-memory-test-harness'

export type HarnessFactory = (options?: Parameters<typeof setupHarness>[0]) => Promise<S08Harness>

export const EXTRA_TOOLS = ['accept_experience', 'list_experiences', 'review_experience']
export const FIVE_TOOL_OPERATIONS: MemoryMcpToolOperation[] = [
  { name: 'recall', access: 'read', scope: 'botPrivate' },
  { name: 'write', access: 'write', scope: 'botPrivate' },
  { name: 'accept_experience', access: 'write', scope: 'botPrivate' },
  { name: 'list_experiences', access: 'read', scope: 'botPrivate' },
  { name: 'review_experience', access: 'read', scope: 'botPrivate' }
]

type UrlToolServer = Extract<BotToolServer, { url: string }>

export function urlServer(tools: SessionMcpTools, name: string): UrlToolServer {
  const server = tools.servers.find(
    (entry): entry is UrlToolServer => entry.name === name && 'url' in entry
  )
  if (!server) {
    throw new Error(`Missing URL server ${name}`)
  }
  return server
}

export function bearer(tools: SessionMcpTools, server: UrlToolServer): string {
  return resolveAuth(tools, server.headers?.authorization ?? '')
}

export async function rawMcp(
  tools: SessionMcpTools,
  body: Record<string, unknown>,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: Headers; text: string; json: Record<string, unknown> }> {
  const server = urlServer(tools, 'memory-fake-mem')
  const authorization = bearer(tools, server)
  const response = await fetch(server.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authorization ? { authorization } : {}),
      ...headers
    },
    body: JSON.stringify(body)
  })
  const text = await response.text()
  return { status: response.status, headers: response.headers, text, json: parseJsonRecord(text) }
}
