import type {
  MemoryMcpToolOperation,
  MemoryScopeContext
} from '../../../shared/memory-providers/memory-provider-schemas'
import { RelayRefusal } from './bot-tool-relay-requests'

const WRITE_TOOL_WORDS = new Set([
  'write',
  'remember',
  'retain',
  'store',
  'add',
  'create',
  'update',
  'edit',
  'delete',
  'remove',
  'forget',
  'ingest',
  'import',
  'sync',
  'link',
  'unlink',
  'move',
  'merge',
  'reset',
  'clear',
  'provision',
  'mint'
])
const READ_TOOL_WORDS = new Set([
  'recall',
  'search',
  'query',
  'get',
  'list',
  'browse',
  'read',
  'fetch',
  'find',
  'lookup',
  'show',
  'describe',
  'status'
])
const FORBIDDEN_ARGUMENT_KEYS = new Set([
  'botid',
  'bank',
  'bankid',
  'bankname',
  'kb',
  'kbid',
  'knowledgebase',
  'knowledgebaseid',
  'project',
  'projectid',
  'projectkey',
  'owner',
  'ownerid',
  'tenant',
  'tenantid',
  'workspace',
  'workspaceid',
  'session',
  'sessionid',
  'permissions',
  'role',
  'roles'
])
const SAFE_PROTOCOL_METHODS = new Set([
  'initialize',
  'ping',
  'tools/list',
  'resources/list',
  'resources/templates/list',
  'prompts/list',
  'notifications/initialized',
  'notifications/cancelled'
])

function normalizeToolWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

function inferToolOperation(name: string): MemoryMcpToolOperation | null {
  const words = normalizeToolWords(name)
  const write = words.some((word) => WRITE_TOOL_WORDS.has(word))
  const read = words.some((word) => READ_TOOL_WORDS.has(word))
  if (write === read) {
    return null
  }
  const scope = words.some((word) => ['shared', 'kb', 'knowledge'].includes(word))
    ? 'projectShared'
    : words.some((word) => word === 'project')
      ? 'botProject'
      : words.some((word) => ['private', 'personal', 'bank'].includes(word))
        ? 'botPrivate'
        : words.some((word) => ['scratch', 'session'].includes(word))
          ? 'sessionScratch'
          : undefined
  return {
    name,
    access: write ? 'write' : 'read',
    ...(scope ? { scope } : {})
  }
}

function scopeAllows(
  permissions: MemoryScopeContext['permissions'],
  operation: MemoryMcpToolOperation
): boolean {
  const needsWrite = operation.access === 'write'
  if (operation.scope) {
    const permission = permissions[operation.scope]
    return needsWrite ? permission === 'rw' : permission !== 'none'
  }
  if (needsWrite) {
    return permissions.botPrivate === 'rw' || permissions.botProject === 'rw'
  }
  return (
    permissions.botPrivate !== 'none' ||
    permissions.botProject !== 'none' ||
    permissions.projectShared !== 'none' ||
    permissions.sessionScratch !== 'none'
  )
}

function hasForbiddenArgument(value: unknown, depth = 0): boolean {
  if (depth > 4 || value === null || typeof value !== 'object') {
    return false
  }
  if (Array.isArray(value)) {
    return value.some((entry) => hasForbiddenArgument(entry, depth + 1))
  }
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_ARGUMENT_KEYS.has(key.toLowerCase().replace(/[^a-z0-9]/g, ''))) {
      return true
    }
    if (hasForbiddenArgument(entry, depth + 1)) {
      return true
    }
  }
  return false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function authorizeMcpMessage(
  message: unknown,
  scopeCtx: MemoryScopeContext,
  toolOperations?: readonly MemoryMcpToolOperation[]
): void {
  if (!isRecord(message)) {
    throw new RelayRefusal(400, 'Memory relay accepts JSON-RPC MCP requests only.')
  }
  const rpc = message
  if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
    throw new RelayRefusal(400, 'Memory relay accepts JSON-RPC MCP requests only.')
  }
  const method = rpc.method
  if (SAFE_PROTOCOL_METHODS.has(method)) {
    return
  }
  if (method !== 'tools/call') {
    throw new RelayRefusal(403, 'Unsupported memory MCP request.')
  }
  const params = rpc.params
  if (!isRecord(params)) {
    throw new RelayRefusal(400, 'Memory tool call is missing parameters.')
  }
  const call = params
  const toolName = call.name
  if (typeof toolName !== 'string' || toolName.length === 0) {
    throw new RelayRefusal(400, 'Memory tool call is missing a tool name.')
  }
  if (hasForbiddenArgument(call.arguments)) {
    throw new RelayRefusal(
      403,
      'Memory tool call cannot override bot, bank, project, knowledge base, or session identity.'
    )
  }
  const operation =
    toolOperations?.find((entry) => entry.name === toolName) ?? inferToolOperation(toolName)
  if (!operation) {
    throw new RelayRefusal(403, 'Memory tool operation is not allowed.')
  }
  if (!scopeAllows(scopeCtx.permissions, operation)) {
    throw new RelayRefusal(403, 'Memory tool operation is not permitted for this scope.')
  }
}

export function authorizeMcpBody(
  body: Buffer,
  scopeCtx: MemoryScopeContext,
  toolOperations?: readonly MemoryMcpToolOperation[]
): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(body.toString('utf8'))
  } catch {
    throw new RelayRefusal(400, 'Memory relay accepts JSON-RPC MCP requests only.')
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed]
  if (messages.length === 0) {
    throw new RelayRefusal(400, 'Memory relay accepts JSON-RPC MCP requests only.')
  }
  for (const message of messages) {
    authorizeMcpMessage(message, scopeCtx, toolOperations)
  }
}
