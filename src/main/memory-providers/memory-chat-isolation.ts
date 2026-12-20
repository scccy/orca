import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import {
  classifyMemoryChatScope,
  restrictMemoryPermissionsForChat,
  type MemoryChatScope
} from '../../shared/memory-providers/memory-chat-scope'
import type {
  MemoryScopePermissions,
  MemorySessionRole
} from '../../shared/memory-providers/memory-provider-schemas'
import type { ScopeResolverDeps } from './memory-scope-resolution'

type ChatScopeDeps = Pick<ScopeResolverDeps, 'getOrchestrationDb' | 'getConversationLinks'>

type ChatEvidence = {
  links: readonly ExternalConversationLink[]
  askers?: readonly BotRequestAsker[]
  failed: boolean
}

function readChatEvidence(deps: ChatScopeDeps, sessionId: string): ChatEvidence {
  let links: readonly ExternalConversationLink[] = []
  let askers: readonly BotRequestAsker[] | undefined
  let failed = false
  try {
    links = deps.getConversationLinks?.(sessionId) ?? []
  } catch {
    failed = true
  }
  try {
    askers = deps.getOrchestrationDb?.()?.getBotConversationActsFor?.(sessionId)?.actsFor
  } catch {
    failed = true
  }
  return { links, ...(askers !== undefined ? { askers } : {}), failed }
}

function unknownChatScope(): MemoryChatScope {
  return classifyMemoryChatScope({ sessionRole: 'bot-chat', links: [], askers: [] })!
}

function classifyEvidence(evidence: ChatEvidence): MemoryChatScope {
  if (evidence.failed) {
    return unknownChatScope()
  }
  return (
    classifyMemoryChatScope({
      sessionRole: 'bot-chat',
      links: evidence.links,
      ...(evidence.askers !== undefined ? { askers: evidence.askers } : {})
    }) ?? unknownChatScope()
  )
}

export function resolveSessionChatScope(
  deps: ChatScopeDeps,
  input: {
    sessionId: string
    lineageRootId?: string
    sessionRole: MemorySessionRole
  }
): MemoryChatScope | undefined {
  if (input.sessionRole === 'bot-chat') {
    return classifyEvidence(readChatEvidence(deps, input.sessionId))
  }
  if (
    input.sessionRole === 'worker-dispatch' &&
    input.lineageRootId &&
    input.lineageRootId !== input.sessionId
  ) {
    const evidence = readChatEvidence(deps, input.lineageRootId)
    if (!evidence.failed && evidence.links.length === 0 && evidence.askers === undefined) {
      return undefined
    }
    return classifyEvidence(evidence)
  }
  return undefined
}

export function applyChatIsolation(
  deps: ChatScopeDeps,
  input: {
    sessionId: string
    lineageRootId?: string
    sessionRole: MemorySessionRole
  },
  permissions: MemoryScopePermissions
): { chat?: MemoryChatScope; permissions: MemoryScopePermissions } {
  const chat = resolveSessionChatScope(deps, input)
  return {
    ...(chat ? { chat } : {}),
    permissions: restrictMemoryPermissionsForChat(permissions, chat)
  }
}
