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
import { botToolRelay } from '../bots/tool-relay/bot-tool-relay'
import {
  defaultMemoryProviderConfigPath,
  MemoryProviderConfigStore
} from './memory-provider-config-store'
import {
  defaultMemoryAdminSecretsPath,
  defaultMemoryBotSecretsPath,
  MemoryCredentialStore
} from './memory-credential-store'
import { resolveDispatchBotIdFor, resolveProviderProjectLink } from './memory-provider-bot-identity'
import { type MemoryProviderPluginHost, MemoryProviderRegistry } from './memory-provider-registry'
import { MemoryRuntimeCoordinator } from './memory-runtime-coordinator'
import { ScopeResolver, type ScopeResolverDeps } from './scope-resolver'
import { resolveProjectKeyForDirectory } from './memory-scope-resolution'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type {
  BindWorkerMemoryInput,
  WorkerMemoryBinding,
  WorkerMemoryBindingRegistry
} from './worker-memory-bindings'
import type {
  WorkerTerminalMemoryChannel,
  WorkerTerminalMemoryChannelRegistry
} from './worker-terminal-memory-channels'
import { WorkerMemoryHost, type MemoryProviderRelay } from './worker-memory-host'

export type MemoryProviderServiceDeps = Omit<ScopeResolverDeps, 'bots'> & {
  userDataPath: string
  bots: () => readonly Bot[]
  botsRoot?: () => string
  relay?: MemoryProviderRelay
  getTerminalProcessIncarnation?: (terminalHandle: string) => string | null
}

export class MemoryProviderService {
  readonly configStore: MemoryProviderConfigStore
  readonly credentialStore: MemoryCredentialStore
  readonly registry: MemoryProviderRegistry
  readonly scopeResolver: ScopeResolver
  readonly coordinator: MemoryRuntimeCoordinator
  private readonly relay: MemoryProviderRelay
  private readonly workers: WorkerMemoryHost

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
      getWorkerMemoryBinding: (sessionId, lineageRootId) =>
        this.workerBindings.findForSession(sessionId, lineageRootId),
      resolveWorktreePath: deps.resolveWorktreePath,
      resolveGitCommonDir: deps.resolveGitCommonDir,
      resolveRealPath: deps.resolveRealPath,
      defaultActorId: deps.defaultActorId,
      resolveProjectLink: (bot, projectKey) => this.resolveProjectLink(bot, projectKey)
    })
    this.relay = deps.relay ?? botToolRelay
    this.coordinator = new MemoryRuntimeCoordinator(this.registry, this.scopeResolver, this.relay)
    this.workers = new WorkerMemoryHost({
      bots: deps.bots,
      getTerminalProcessIncarnation: deps.getTerminalProcessIncarnation,
      relay: this.relay,
      coordinator: this.coordinator,
      registry: this.registry,
      scopeResolver: this.scopeResolver,
      resolveDispatchBotId: (dispatchId) => this.resolveDispatchBotId(dispatchId)
    })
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

  async botProjectKeys(bot: Bot): Promise<string[]> {
    const keys = new Set<string>()
    if (!bot.projectId) {
      return []
    }
    keys.add(bot.projectId)
    const project = this.deps.getProjects?.().find((candidate) => candidate.id === bot.projectId)
    const repoId = project?.members?.[0]?.repoId ?? project?.sourceRepoIds?.[0]
    const repo = repoId ? this.deps.getRepo?.(repoId) : undefined
    if (repo?.path) {
      try {
        keys.add((await resolveProjectKeyForDirectory(this.deps, repo.path)).projectKey)
      } catch {
        // Unreadable project repo still keeps the explicit project id binding.
      }
    }
    return [...keys]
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

  resolveCallerBotId(callerSessionId: string | null | undefined): string | null {
    if (!callerSessionId) {
      return null
    }
    return this.deps.bots().find((bot) => bot.chatSessionId === callerSessionId)?.id ?? null
  }

  resolveProjectLink(bot: Bot, projectKey: string): Promise<'ro' | 'rw' | null> {
    return resolveProviderProjectLink(this.registry, bot, projectKey)
  }

  resolveDispatchBotId(dispatchId: string): string | null {
    return resolveDispatchBotIdFor(this.deps, dispatchId)
  }

  get workerBindings(): WorkerMemoryBindingRegistry {
    return this.workers.bindings
  }

  get workerTerminalChannels(): WorkerTerminalMemoryChannelRegistry {
    return this.workers.channels
  }

  getWorkerMemoryBinding(
    sessionId: string,
    lineageRootId?: string
  ): WorkerMemoryBinding | undefined {
    return this.workers.getWorkerMemoryBinding(sessionId, lineageRootId)
  }

  markWorkerMemoryToolsUnavailable(
    sessionId: string,
    reason: string
  ): WorkerMemoryBinding | undefined {
    return this.workers.markWorkerMemoryToolsUnavailable(sessionId, reason)
  }

  workerMemoryExpected(botId: string | null | undefined): boolean {
    return this.workers.workerMemoryExpected(botId)
  }

  bindWorkerMemory(input: BindWorkerMemoryInput): Promise<WorkerMemoryBinding> {
    return this.workers.bindWorkerMemory(input)
  }

  releaseWorkerMemorySession(
    sessionId: string | null | undefined,
    options?: { lineageRootId?: string; reason?: string }
  ): Promise<void> {
    return this.workers.releaseWorkerMemorySession(sessionId, options)
  }

  endSessionMemory(
    sessionId: string,
    input: {
      workspaceId: string
      lineageRootId?: string
      launchDirectory?: string
      sessionRole?: MemorySessionRole
      reason?: string
    }
  ): Promise<void> {
    return this.workers.endSessionMemory(sessionId, input)
  }

  releaseWorkerMemoryDispatch(dispatchId: string, reason = 'released'): Promise<void> {
    return this.workers.releaseWorkerMemoryDispatch(dispatchId, reason)
  }

  releaseWorkerMemoryTerminal(
    terminalHandle: string,
    options?: { exceptDispatchId?: string; reason?: string }
  ): Promise<void> {
    return this.workers.releaseWorkerMemoryTerminal(terminalHandle, options)
  }

  revokeWorkerMemoryBot(botId: string, reason = 'bot_revoked'): Promise<void> {
    return this.workers.revokeWorkerMemoryBot(botId, reason)
  }

  revokeWorkerMemoryProvider(providerId: string, reason = 'provider_revoked'): Promise<void> {
    return this.workers.revokeWorkerMemoryProvider(providerId, reason)
  }

  getActiveWorkerTerminalMemoryChannel(
    terminalHandle: string
  ): WorkerTerminalMemoryChannel | undefined {
    return this.workers.getActiveWorkerTerminalMemoryChannel(terminalHandle)
  }

  activateWorkerTerminalMemoryChannel(
    terminalHandle: string,
    processHandle = terminalHandle
  ): void {
    this.workers.activateWorkerTerminalMemoryChannel(terminalHandle, processHandle)
  }

  revokeWorkerTerminalMemoryChannelByHandle(
    terminalHandle: string,
    reason = 'terminal_closed'
  ): void {
    this.workers.revokeWorkerTerminalMemoryChannelByHandle(terminalHandle, reason)
  }

  revokeWorkerTerminalMemoryChannelBySession(sessionId: string, reason: string): void {
    this.workers.revokeWorkerTerminalMemoryChannelBySession(sessionId, reason)
  }

  adoptWorkerTerminalMemory(input: {
    dispatchId: string
    sessionId: string
    botId: string | null
    agent?: string
    worktreeId?: string
    terminalHandle: string
  }): Promise<{ warning?: string; channelContinued: boolean; botId: string | null }> {
    return this.workers.adoptWorkerTerminalMemory(input)
  }

  resolveWorkerMemoryTools(input: {
    binding: Pick<
      WorkerMemoryBinding,
      | 'sessionId'
      | 'dispatchId'
      | 'worktreeId'
      | 'launchDirectory'
      | 'instanceId'
      | 'terminalHandle'
    >
    provider: string
    workspaceId: string
    launchDirectory: string
    ttlMs?: number
  }): Promise<SessionMcpTools> {
    return this.workers.resolveWorkerMemoryTools(input)
  }

  dispose(): void {
    this.registry.dispose()
    this.workers.bindings.clear()
    this.workers.channels.clear()
  }
}
