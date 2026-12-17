import { realpath } from 'node:fs/promises'
import { sep } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import { botNativeMemoryOn } from '../../shared/memory-providers/memory-provider-schemas'
import type {
  MemoryScopeContext,
  MemorySessionRole
} from '../../shared/memory-providers/memory-provider-schemas'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botHomeFolder, botsRootFolder } from '../bots/bot-home'
import { botToolRelay, type BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import {
  defaultMemoryProviderConfigPath,
  MemoryProviderConfigStore
} from './memory-provider-config-store'
import {
  defaultMemoryAdminSecretsPath,
  defaultMemoryBotSecretsPath,
  MemoryCredentialStore
} from './memory-credential-store'
import { type MemoryProviderPluginHost, MemoryProviderRegistry } from './memory-provider-registry'
import { MemoryRuntimeCoordinator } from './memory-runtime-coordinator'
import { ScopeResolver, type ScopeResolverDeps } from './scope-resolver'

export type MemoryProviderServiceDeps = Omit<ScopeResolverDeps, 'bots'> & {
  userDataPath: string
  bots: () => readonly Bot[]
  botsRoot?: () => string
  relay?: Pick<BotToolRelay, 'grantMemoryScope'>
}

export class MemoryProviderService {
  readonly configStore: MemoryProviderConfigStore
  readonly credentialStore: MemoryCredentialStore
  readonly registry: MemoryProviderRegistry
  readonly scopeResolver: ScopeResolver
  readonly coordinator: MemoryRuntimeCoordinator
  private readonly relay: Pick<BotToolRelay, 'grantMemoryScope'>

  constructor(private readonly deps: MemoryProviderServiceDeps) {
    this.configStore = new MemoryProviderConfigStore(
      defaultMemoryProviderConfigPath(deps.userDataPath)
    )
    this.credentialStore = new MemoryCredentialStore({
      adminPath: defaultMemoryAdminSecretsPath(deps.userDataPath),
      botPath: defaultMemoryBotSecretsPath(deps.userDataPath)
    })
    this.registry = new MemoryProviderRegistry(this.configStore, this.credentialStore)
    this.scopeResolver = new ScopeResolver({
      bots: deps.bots,
      getRepo: deps.getRepo,
      getProjects: deps.getProjects,
      getWorktreeMeta: deps.getWorktreeMeta,
      getFolderWorkspace: deps.getFolderWorkspace,
      getSessionRecord: deps.getSessionRecord,
      getOrchestrationDb: deps.getOrchestrationDb,
      resolveWorktreePath: deps.resolveWorktreePath,
      resolveGitCommonDir: deps.resolveGitCommonDir,
      resolveRealPath: deps.resolveRealPath,
      defaultActorId: deps.defaultActorId
    })
    this.relay = deps.relay ?? botToolRelay
    this.coordinator = new MemoryRuntimeCoordinator(this.registry, this.scopeResolver, this.relay)
  }

  bindPluginService(host: MemoryProviderPluginHost | null): void {
    this.registry.bindPluginService(host)
  }

  botFolder(bot: Pick<Bot, 'folder'>): string {
    return botHomeFolder(bot, this.deps.botsRoot?.())
  }

  getBot(botId: string): Bot | undefined {
    return this.deps.bots().find((bot) => bot.id === botId)
  }

  isGlobalTakeoverActiveSync(): boolean {
    return this.configStore.isTakeoverActiveSync()
  }

  isNativeMemoryEnabledForBot(bot: Bot): boolean {
    return botNativeMemoryOn(bot) && !this.isGlobalTakeoverActiveSync()
  }

  isNativeMemoryEnabledById(botId: string): boolean {
    if (this.isGlobalTakeoverActiveSync()) {
      return false
    }
    const bot = this.getBot(botId)
    return bot ? botNativeMemoryOn(bot) : true
  }

  async isBotFolderContained(bot: Pick<Bot, 'folder'>): Promise<boolean> {
    const root = await realpath(this.deps.botsRoot?.() ?? botsRootFolder()).catch(() => null)
    const folder = await realpath(this.botFolder(bot)).catch(() => null)
    if (!root || !folder) {
      return false
    }
    return folder === root || folder.startsWith(`${root}${sep}`)
  }

  async resolveBotScope(input: {
    botId: string
    projectKey?: string
    workspaceId?: string
    sessionRole?: MemorySessionRole
    actorId?: string
  }): Promise<{ bot: Bot; ctx: MemoryScopeContext }> {
    const bot = this.deps.bots().find((entry) => entry.id === input.botId)
    if (!bot) {
      throw new Error(`Bot ${input.botId} not found`)
    }
    const workspaceId = input.workspaceId ?? folderWorkspaceKey(bot.folderWorkspaceId)
    const resolved = await this.scopeResolver.resolve({
      sessionId: `rpc:${bot.id}`,
      workspaceId,
      launchDirectory: botHomeFolder(bot, this.deps.botsRoot?.()),
      sessionRole: input.sessionRole ?? 'bot-chat',
      actorId: input.actorId
    })
    if (!resolved) {
      throw new Error(`Could not resolve memory scope for bot ${input.botId}`)
    }
    return {
      bot: resolved.bot,
      ctx: input.projectKey ? { ...resolved.ctx, projectKey: input.projectKey } : resolved.ctx
    }
  }

  dispose(): void {
    this.registry.dispose()
  }
}
