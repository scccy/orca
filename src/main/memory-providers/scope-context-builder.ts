import type { Bot } from '../../shared/bot-types'
import type {
  MemoryScopeCaller,
  MemoryScopePermissions,
  MemorySessionRole
} from '../../shared/memory-providers/memory-provider-schemas'
import type { MemoryChatScope } from '../../shared/memory-providers/memory-chat-scope'
import type { ResolvedBotScope } from './memory-scope-resolution'

export type ScopeIdentityFields = {
  worktreeId?: string
  isMainWorktree?: boolean
  branch?: string
  runId?: string
  dispatchId?: string
  caller?: MemoryScopeCaller
  chat?: MemoryChatScope
}

export function buildScopeContext(input: {
  bot: Bot
  session: { sessionId: string; lineageRootId?: string; actorId?: string }
  projectInfo: { projectKey?: string; projectName?: string; repoRoot?: string }
  sessionRole: MemorySessionRole
  permissions: MemoryScopePermissions
  identity?: ScopeIdentityFields
  defaultActorId?: () => string | null | undefined
}): ResolvedBotScope['ctx'] {
  const actorId = input.session.actorId?.trim() || input.defaultActorId?.()?.trim() || 'owner'
  const lineageRootId = input.session.lineageRootId?.trim() || input.session.sessionId
  const identity = input.identity ?? {}
  return {
    botId: input.bot.id,
    botName: input.bot.name,
    actorId,
    ...(input.projectInfo.projectKey ? { projectKey: input.projectInfo.projectKey } : {}),
    ...(input.projectInfo.projectName ? { projectName: input.projectInfo.projectName } : {}),
    ...(input.projectInfo.repoRoot ? { repoRoot: input.projectInfo.repoRoot } : {}),
    ...(identity.worktreeId ? { worktreeId: identity.worktreeId } : {}),
    ...(identity.isMainWorktree !== undefined ? { isMainWorktree: identity.isMainWorktree } : {}),
    ...(identity.branch ? { branch: identity.branch } : {}),
    ...(identity.runId ? { runId: identity.runId } : {}),
    ...(identity.dispatchId ? { dispatchId: identity.dispatchId } : {}),
    ...(identity.caller ? { caller: { ...identity.caller } } : {}),
    ...(identity.chat
      ? {
          chatVisibility: identity.chat.chatVisibility,
          isSharedChannel: identity.chat.isSharedChannel,
          ...(identity.chat.externalWorkspaceId
            ? { externalWorkspaceId: identity.chat.externalWorkspaceId }
            : {}),
          ...(identity.chat.externalChannelId
            ? { externalChannelId: identity.chat.externalChannelId }
            : {}),
          ...(identity.chat.requesterId ? { requesterId: identity.chat.requesterId } : {}),
          ...(identity.chat.isOwnerRequester !== undefined
            ? { isOwnerRequester: identity.chat.isOwnerRequester }
            : {})
        }
      : {}),
    sessionId: input.session.sessionId,
    lineageRootId,
    sessionRole: input.sessionRole,
    permissions: { ...input.permissions }
  }
}
