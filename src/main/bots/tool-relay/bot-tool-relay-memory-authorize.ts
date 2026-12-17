import type {
  MemoryMcpToolOperation,
  MemoryScopeContext
} from '../../../shared/memory-providers/memory-provider-schemas'
import { RelayRefusal } from './bot-tool-relay-requests'

const BASE_TOOL_OPERATIONS: Record<string, MemoryMcpToolOperation['access']> = {
  recall: 'read',
  write: 'write'
}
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

function inferToolOperation(name: string): MemoryMcpToolOperation | null {
  if (!Object.hasOwn(BASE_TOOL_OPERATIONS, name)) {
    return null
  }
  const access = BASE_TOOL_OPERATIONS[name]
  if (!access) {
    return null
  }
  return { name, access }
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

const MAX_ARGUMENT_DEPTH = 64

function hasForbiddenArgument(value: unknown): boolean {
  if (value === null || typeof value !== 'object') {
    return false
  }
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (current.depth > MAX_ARGUMENT_DEPTH) {
      return true
    }
    if (Array.isArray(current.value)) {
      for (const entry of current.value) {
        stack.push({ value: entry, depth: current.depth + 1 })
      }
      continue
    }
    if (!isRecord(current.value)) {
      continue
    }
    for (const [key, entry] of Object.entries(current.value)) {
      if (FORBIDDEN_ARGUMENT_KEYS.has(key.toLowerCase().replace(/[^a-z0-9]/g, ''))) {
        return true
      }
      if (entry !== null && typeof entry === 'object') {
        stack.push({ value: entry, depth: current.depth + 1 })
      }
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
    toolOperations !== undefined
      ? toolOperations.find((entry) => entry.name === toolName)
      : inferToolOperation(toolName)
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
