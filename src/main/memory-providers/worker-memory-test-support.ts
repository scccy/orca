import { rm } from 'node:fs/promises'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../shared/bot-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'

export const tempDirs: string[] = []
export const servers: { close: () => Promise<void> }[] = []
let resetStore: (() => void) | null = null

export async function cleanupWorkerMemoryTestResources(): Promise<void> {
  resetStore?.()
  resetStore = null
  await Promise.all(servers.splice(0).map((server) => server.close()))
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
}

export function installFakeEncryptedSecretStore(): () => void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plain) =>
      Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher) =>
      Buffer.from(cipher.toString('utf8').slice(4), 'base64').toString('utf8')
  })
  resetStore = () => {
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => 'unavailable',
      encryptString: () => {
        throw new Error('unavailable')
      },
      decryptString: () => {
        throw new Error('unavailable')
      }
    })
  }
  return () => {
    resetStore?.()
    resetStore = null
  }
}

export function makeBot(
  overrides: Partial<Bot> & { id: string; name: string; folder: string; folderWorkspaceId: string }
): Bot {
  return {
    hostId: 'local',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides
  }
}

export function userMessage(text: string): AgentJournalMessageItem {
  return { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
}

export function assistantMessage(text: string): AgentJournalMessageItem {
  return { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
}

export function resolveAuth(tools: SessionMcpTools, value: string): string {
  return value.replace(/\$\{([^}]+)\}/g, (_, key: string) => tools.env[key] ?? '')
}

export function toRpcBody(body: Record<string, unknown>): Record<string, unknown> {
  if (body.jsonrpc === '2.0') {
    return body
  }
  const { tool, ...args } = body
  return {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: tool, arguments: args }
  }
}

export function unwrapRpc(parsed: Record<string, unknown>): Record<string, unknown> {
  return isRecord(parsed.result) ? parsed.result : parsed
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseJsonRecord(text: string): Record<string, unknown> {
  if (!text) {
    return {}
  }
  const parsed: unknown = JSON.parse(text)
  return isRecord(parsed) ? parsed : {}
}

export async function mcpCall(
  tools: SessionMcpTools,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
  urlOverride?: string
): Promise<{ status: number; json: Record<string, unknown> }> {
  const server = tools.servers[0]
  if (!server || !('url' in server)) {
    throw new Error('No memory MCP server configured')
  }
  const authorization = resolveAuth(tools, server.headers?.authorization ?? '')
  const response = await fetch(urlOverride ?? server.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authorization ? { authorization } : {}),
      ...extraHeaders
    },
    body: JSON.stringify(toRpcBody(body))
  })
  const text = await response.text()
  return {
    status: response.status,
    json: unwrapRpc(parseJsonRecord(text))
  }
}

export function firstServerUrl(tools: SessionMcpTools): string {
  const server = tools.servers[0]
  return server && 'url' in server ? server.url : ''
}

export function parseCodexTerminalArgs(args: string[]): { url: string; envVar: string } {
  let url = ''
  let envVar = ''
  for (const arg of args) {
    if (!arg.startsWith('mcp_servers.')) {
      continue
    }
    const equals = arg.indexOf('=')
    if (equals === -1) {
      continue
    }
    const key = arg.slice(0, equals)
    const value = arg.slice(equals + 1).replace(/^'|'$/g, '')
    if (key.endsWith('.url')) {
      url = value
    }
    if (key.endsWith('.bearer_token_env_var')) {
      envVar = value
    }
  }
  return { url, envVar }
}
