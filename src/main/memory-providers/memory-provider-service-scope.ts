import { realpath } from 'node:fs/promises'
import { sep } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type {
  MemoryScopeContext,
  MemorySessionRole
} from '../../shared/memory-providers/memory-provider-schemas'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botHomeFolder, botsRootFolder } from '../bots/bot-home'
import { resolveProjectKeyForDirectory } from './memory-scope-resolution'
import type { MemoryProviderServiceDeps } from './memory-provider-service'
import type { ScopeResolver } from './scope-resolver'

export function serviceBotFolder(
  deps: MemoryProviderServiceDeps,
  bot: Pick<Bot, 'folder'>
): string {
  return botHomeFolder(bot, deps.botsRoot?.())
}

export async function serviceIsBotFolderContained(
  deps: MemoryProviderServiceDeps,
  bot: Pick<Bot, 'folder'>
): Promise<boolean> {
  const root = await realpath(deps.botsRoot?.() ?? botsRootFolder()).catch(() => null)
  const folder = await realpath(serviceBotFolder(deps, bot)).catch(() => null)
  if (!root || !folder) {
    return false
  }
  return folder === root || folder.startsWith(`${root}${sep}`)
}

export async function serviceBotProjectKeys(
  deps: MemoryProviderServiceDeps,
  bot: Bot
): Promise<string[]> {
  const keys = new Set<string>()
  if (!bot.projectId) {
    return []
  }
  keys.add(bot.projectId)
  const project = deps.getProjects?.().find((candidate) => candidate.id === bot.projectId)
  const repoId = project?.members?.[0]?.repoId ?? project?.sourceRepoIds?.[0]
  const repo = repoId ? deps.getRepo?.(repoId) : undefined
  if (repo?.path) {
    try {
      keys.add((await resolveProjectKeyForDirectory(deps, repo.path)).projectKey)
    } catch {
      // Unreadable project repo still keeps the explicit project id binding.
    }
  }
  return [...keys]
}

export async function resolveServiceBotScope(
  deps: MemoryProviderServiceDeps,
  scopeResolver: ScopeResolver,
  input: {
    botId: string
    projectKey?: string
    workspaceId?: string
    sessionRole?: MemorySessionRole
    actorId?: string
  }
): Promise<{ bot: Bot; ctx: MemoryScopeContext }> {
  const bot = deps.bots().find((entry) => entry.id === input.botId)
  if (!bot) {
    throw new Error(`Bot ${input.botId} not found`)
  }
  const workspaceId = input.workspaceId ?? folderWorkspaceKey(bot.folderWorkspaceId)
  const resolved = await scopeResolver.resolve({
    sessionId: `rpc:${bot.id}`,
    workspaceId,
    launchDirectory: botHomeFolder(bot, deps.botsRoot?.()),
    sessionRole: input.sessionRole ?? 'bot-chat',
    ...(input.actorId ? { actorId: input.actorId } : {})
  })
  if (!resolved) {
    throw new Error(`Could not resolve memory scope for bot ${input.botId}`)
  }
  return {
    bot: resolved.bot,
    ctx: input.projectKey ? { ...resolved.ctx, projectKey: input.projectKey } : resolved.ctx
  }
}
