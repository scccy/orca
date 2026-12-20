import type {
  MemoryMcpToolOperation,
  MemoryScopeContext
} from '../../../shared/memory-providers/memory-provider-schemas'
import { isRestrictedMemoryChat } from '../../../shared/memory-providers/memory-chat-scope'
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
  'roles',
  'dispatch',
  'dispatchid',
  'run',
  'runid',
  'worktree',
  'worktreeid',
  'ismainworktree',
  'is_main_worktree',
  'branch',
  'actor',
  'actorid',
  'caller',
  'callerid',
  'callerkind',
  'chatvisibility',
  'issharedchannel',
  'externalworkspaceid',
  'externalchannelid',
  'requesterid',
  'isownerrequester',
  'chatcontext',
  'sharedchannel'
])
const SAFE_PROTOCOL_METHODS = new Set([
  'initialize',
  'server/discover',
  'ping',
  'tools/list',
  'resources/list',
  'resources/templates/list',
  'prompts/list',
  'notifications/initialized',
  'notifications/cancelled'
])
const MANAGEMENT_VERBS = new Set([
  'bind',
  'unbind',
  'link',
  'unlink',
  'create',
  'delete',
  'remove',
  'update',
  'edit',
  'ingest',
  'ensure',
  'provision',
  'sync',
  'move',
  'merge',
  'reset',
  'clear',
  'list',
  'get',
  'show',
  'describe',
  'status'
])
const MANAGEMENT_TARGETS = new Set([
  'kb',
  'kbs',
  'knowledge',
  'knowledgebase',
  'document',
  'documents',
  'doc',
  'docs',
  'bank',
  'banks',
  'project',
  'projectkb',
  'projectkbs'
])
const MANAGEMENT_DOCUMENT_TARGETS = new Set(['document', 'documents', 'doc', 'docs'])
const MANAGEMENT_WRITE_VERBS = [
  'create',
  'delete',
  'remove',
  'update',
  'edit',
  'sync',
  'bind',
  'unbind',
  'link',
  'unlink',
  'move',
  'merge',
  'reset',
  'clear',
  'provision',
  'ensure',
  'ingest'
]

function isManagementTool(name: string): boolean {
  const words = new Set(
    name
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
  )
  if (['bind', 'unbind', 'link', 'unlink'].some((word) => words.has(word))) {
    return true
  }
  if (['ingest', 'ensure', 'provision'].some((word) => words.has(word))) {
    return true
  }
  const hasVerb = [...words].some((word) => MANAGEMENT_VERBS.has(word))
  const hasTarget = [...words].some((word) => MANAGEMENT_TARGETS.has(word))
  if (!hasVerb || !hasTarget) {
    return false
  }
  if ([...words].some((word) => MANAGEMENT_DOCUMENT_TARGETS.has(word))) {
    return true
  }
  return [...words].some((word) => MANAGEMENT_WRITE_VERBS.includes(word))
}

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

function scopeAllows(scopeCtx: MemoryScopeContext, operation: MemoryMcpToolOperation): boolean {
  const permissions = scopeCtx.permissions
  const restrictedChat =
    scopeCtx.chatVisibility !== undefined && scopeCtx.chatVisibility !== 'private-home'
  if (restrictedChat && !operation.scope) {
    return false
  }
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
  toolOperations: readonly MemoryMcpToolOperation[] | undefined,
  options: { sharedChannelIsolation?: boolean } | undefined
): void {
  if (!isRecord(message)) {
    throw new RelayRefusal(400, 'Memory relay accepts JSON-RPC MCP requests only.')
  }
  const rpc = message
  if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
    throw new RelayRefusal(400, 'Memory relay accepts JSON-RPC MCP requests only.')
  }
  if (isRestrictedMemoryChat(scopeCtx) && options?.sharedChannelIsolation !== true) {
    throw new RelayRefusal(
      403,
      'Memory tool call is not allowed for a shared-channel scope without provider isolation support.'
    )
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
  if (isManagementTool(toolName)) {
    throw new RelayRefusal(
      403,
      'Memory management operations are not available to bot or worker memory tools.'
    )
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
  if (!scopeAllows(scopeCtx, operation)) {
    throw new RelayRefusal(403, 'Memory tool operation is not permitted for this scope.')
  }
}

export function authorizeMcpBody(
  body: Buffer,
  scopeCtx: MemoryScopeContext,
  toolOperations?: readonly MemoryMcpToolOperation[],
  options?: { sharedChannelIsolation?: boolean }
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
    authorizeMcpMessage(message, scopeCtx, toolOperations, options)
  }
}
