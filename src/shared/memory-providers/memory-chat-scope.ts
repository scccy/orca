import { actsForOwner, type BotRequestAsker } from '../bots/bot-acts-for'
import type { ExternalConversationLink } from '../connectors/external-conversation-link'
import {
  isSlackChannelThread,
  slackPlaceOfConversation,
  type SlackPlace
} from '../connectors/slack-place'
import type {
  MemoryChatVisibility,
  MemoryScopePermissions,
  MemorySessionRole
} from './memory-scope-context-schema'

export { MEMORY_CHAT_VISIBILITIES, type MemoryChatVisibility } from './memory-scope-context-schema'

export type MemoryChatScope = {
  chatVisibility: MemoryChatVisibility
  isSharedChannel: boolean
  externalWorkspaceId?: string
  externalChannelId?: string
  requesterId?: string
  isOwnerRequester?: boolean
}

export type MemoryChatScopeEvidence = {
  sessionRole: MemorySessionRole
  links: readonly ExternalConversationLink[]
  askers?: readonly BotRequestAsker[]
}

const VISIBILITY_RANK: Record<MemoryChatVisibility, number> = {
  'private-home': 0,
  'non-owner': 1,
  'shared-channel': 2,
  unknown: 3
}

function privateHomeScope(): MemoryChatScope {
  return { chatVisibility: 'private-home', isSharedChannel: false }
}

function unknownScope(isSharedChannel: boolean): MemoryChatScope {
  return { chatVisibility: 'unknown', isSharedChannel }
}

function sameChatIdentity(a: MemoryChatScope, b: MemoryChatScope): boolean {
  return (
    a.externalWorkspaceId === b.externalWorkspaceId &&
    a.externalChannelId === b.externalChannelId &&
    a.requesterId === b.requesterId
  )
}

function mergeChatScopes(a: MemoryChatScope, b: MemoryChatScope): MemoryChatScope {
  if (VISIBILITY_RANK[a.chatVisibility] < VISIBILITY_RANK[b.chatVisibility]) {
    return mergeChatScopes(b, a)
  }
  if (a.chatVisibility === 'unknown') {
    return unknownScope(a.isSharedChannel || b.isSharedChannel)
  }
  if (a.chatVisibility === 'shared-channel') {
    if (b.chatVisibility === 'private-home') {
      return a
    }
    return sameChatIdentity(a, b) && b.chatVisibility === 'shared-channel' ? a : unknownScope(true)
  }
  if (a.chatVisibility === 'non-owner') {
    if (b.chatVisibility === 'private-home') {
      return a
    }
    return sameChatIdentity(a, b) ? a : unknownScope(false)
  }
  return privateHomeScope()
}

function requesterFromAskers(
  askers: readonly BotRequestAsker[] | undefined,
  workspaceId: string
): { id: string; isOwner: boolean } | null {
  if (!askers || askers.length === 0) {
    return null
  }
  let personId: string | undefined
  for (const asker of askers) {
    if (asker.kind === 'owner') {
      continue
    }
    if (asker.kind !== 'person') {
      return null
    }
    if (asker.role !== 'owner' && asker.role !== 'member') {
      return null
    }
    if (!asker.userId || asker.workspaceId !== workspaceId) {
      return null
    }
    if (personId !== undefined && personId !== asker.userId) {
      return null
    }
    personId = asker.userId
  }
  const isOwner = actsForOwner(askers)
  if (isOwner && personId === undefined) {
    return { id: 'owner', isOwner: true }
  }
  return personId ? { id: personId, isOwner } : null
}

function classifySlackLink(
  link: ExternalConversationLink,
  place: SlackPlace,
  askers: readonly BotRequestAsker[] | undefined
): MemoryChatScope {
  const isSharedChannel = isSlackChannelThread(link)
  const requester = requesterFromAskers(askers, place.teamId)
  if (!requester) {
    return unknownScope(isSharedChannel)
  }
  const opener = link.opener
  if (opener) {
    if (opener.dm === true && isSharedChannel) {
      return unknownScope(true)
    }
    if (opener.role === 'owner' && !requester.isOwner) {
      return unknownScope(isSharedChannel)
    }
    if (opener.role === 'member' && requester.isOwner) {
      return unknownScope(isSharedChannel)
    }
  }
  const chatVisibility: MemoryChatVisibility = isSharedChannel
    ? 'shared-channel'
    : requester.isOwner
      ? 'private-home'
      : 'non-owner'
  return {
    chatVisibility,
    isSharedChannel,
    externalWorkspaceId: place.teamId,
    externalChannelId: place.channelId,
    requesterId: requester.id,
    isOwnerRequester: requester.isOwner
  }
}

function classifyLink(
  link: ExternalConversationLink,
  askers: readonly BotRequestAsker[] | undefined
): MemoryChatScope {
  if (link.source !== 'slack') {
    return unknownScope(link.opener?.dm !== true)
  }
  const place = slackPlaceOfConversation(link)
  if (!place) {
    return unknownScope(link.opener?.dm !== true)
  }
  return classifySlackLink(link, place, askers)
}

export function classifyMemoryChatScope(
  evidence: MemoryChatScopeEvidence
): MemoryChatScope | undefined {
  if (evidence.sessionRole !== 'bot-chat') {
    return undefined
  }
  if (evidence.links.length > 0) {
    let result: MemoryChatScope | undefined
    for (const link of evidence.links) {
      const next = classifyLink(link, evidence.askers)
      result = result ? mergeChatScopes(result, next) : next
    }
    return result
  }
  if (evidence.askers !== undefined) {
    if (evidence.askers.length === 0) {
      return unknownScope(false)
    }
    return actsForOwner(evidence.askers) ? privateHomeScope() : unknownScope(false)
  }
  return privateHomeScope()
}

export function isVerifiedMemoryChatIdentity(chat: MemoryChatScope): boolean {
  const hasIdentity = Boolean(
    chat.externalWorkspaceId && chat.externalChannelId && chat.requesterId
  )
  if (!hasIdentity) {
    return false
  }
  if (chat.chatVisibility === 'shared-channel') {
    return chat.isSharedChannel && chat.isOwnerRequester !== undefined
  }
  if (chat.chatVisibility === 'non-owner') {
    return !chat.isSharedChannel && chat.isOwnerRequester === false
  }
  return false
}

export function isRestrictedMemoryChat(
  chat: { chatVisibility?: MemoryChatVisibility } | undefined
): boolean {
  return Boolean(chat?.chatVisibility && chat.chatVisibility !== 'private-home')
}

export function providerSupportsSharedChannelIsolation(
  capabilities: { sharedChannelIsolation?: boolean } | undefined
): boolean {
  return capabilities?.sharedChannelIsolation === true
}

export function restrictMemoryPermissionsForChat(
  permissions: MemoryScopePermissions,
  chat: MemoryChatScope | undefined
): MemoryScopePermissions {
  if (!chat || chat.chatVisibility === 'private-home') {
    return permissions
  }
  if (!isVerifiedMemoryChatIdentity(chat)) {
    return {
      botPrivate: 'none',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'none'
    }
  }
  return {
    ...permissions,
    botPrivate: 'none',
    botProject: 'none',
    projectShared: 'none'
  }
}
