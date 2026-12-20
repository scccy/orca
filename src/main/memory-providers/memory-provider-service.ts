import type { Bot } from '../../shared/bot-types'
import { botNativeMemoryOn } from '../../shared/memory-providers/memory-provider-schemas'
import type { MemorySessionRole } from '../../shared/memory-providers/memory-provider-schemas'
import { botToolRelay } from '../bots/tool-relay/bot-tool-relay'
import {
  defaultMemoryProviderConfigPath,
  MemoryProviderConfigStore
} from './memory-provider-config-store'
import type { MemoryCredentialStore } from './memory-credential-store'
import { createMemoryCredentialStore } from './memory-credential-store-factory'
import { resolveDispatchBotIdFor, resolveProviderProjectLink } from './memory-provider-bot-identity'
import type { ProviderLinkBinding } from './memory-provider-bot-identity'
import { type MemoryProviderPluginHost, MemoryProviderRegistry } from './memory-provider-registry'
import { MemoryRuntimeCoordinator } from './memory-runtime-coordinator'
import { ScopeResolver, type ScopeResolverDeps } from './scope-resolver'
import {
  resolveDispatchAccess as resolveDispatchAccessFor,
  type DispatchAccessResult,
  type DispatchAccessTrust
} from './memory-dispatch-access'
import {
  resolveDispatchMemoryToolsFor,
  type DispatchMemoryToolsResult
} from './memory-dispatch-tools'
import type { ToolRelayKeep } from '../bots/tool-relay/bot-tool-relay-fronts'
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
import {
  resolveServiceBotScope,
  serviceBotFolder,
  serviceBotProjectKeys,
  serviceIsBotFolderContained
} from './memory-provider-service-scope'
import { DispatchMemoryBindings } from './memory-dispatch-bindings'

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
  private readonly dispatchBindings: DispatchMemoryBindings

  constructor(private readonly deps: MemoryProviderServiceDeps) {
    this.dispatchBindings = new DispatchMemoryBindings(() => deps.getOrchestrationDb?.() ?? null)
    this.configStore = new MemoryProviderConfigStore(
      defaultMemoryProviderConfigPath(deps.userDataPath)
    )
    this.credentialStore = createMemoryCredentialStore(deps.userDataPath)
    this.registry = new MemoryProviderRegistry(this.configStore, this.credentialStore)
    this.scopeResolver = new ScopeResolver({
      bots: deps.bots,
      getRepo: deps.getRepo,
      getProjects: deps.getProjects,
      getWorktreeMeta: deps.getWorktreeMeta,
      getFolderWorkspace: deps.getFolderWorkspace,
      getSessionRecord: deps.getSessionRecord,
      getOrchestrationDb: deps.getOrchestrationDb,
      getConversationLinks: deps.getConversationLinks,
      getWorkerMemoryBinding: (sessionId, lineageRootId) =>
        this.workerBindings.findForSession(sessionId, lineageRootId),
      resolveWorktreePath: deps.resolveWorktreePath,
      resolveGitCommonDir: deps.resolveGitCommonDir,
      resolveRealPath: deps.resolveRealPath,
      getWorktreeGitInfo: deps.getWorktreeGitInfo,
      resolveGitWorktreeInfo: deps.resolveGitWorktreeInfo,
      defaultActorId: deps.defaultActorId,
      resolveProjectLink: (bot, projectKey, binding) =>
        binding
          ? this.resolveProjectLink(bot, projectKey, binding)
          : this.resolveProjectLink(bot, projectKey)
    })
    this.relay = deps.relay ?? botToolRelay
    const recordDispatchBinding = (binding: Parameters<DispatchMemoryBindings['record']>[0]) =>
      this.dispatchBindings.record(binding)
    this.coordinator = new MemoryRuntimeCoordinator(
      this.registry,
      this.scopeResolver,
      this.relay,
      recordDispatchBinding
    )
    this.workers = new WorkerMemoryHost({
      bots: deps.bots,
      getTerminalProcessIncarnation: deps.getTerminalProcessIncarnation,
      relay: this.relay,
      coordinator: this.coordinator,
      registry: this.registry,
      scopeResolver: this.scopeResolver,
      resolveDispatchBotId: (dispatchId) => this.resolveDispatchBotId(dispatchId),
      recordDispatchBinding
    })
  }

  bindPluginService(host: MemoryProviderPluginHost | null): void {
    this.registry.bindPluginService(host)
  }

  get userDataPath(): string {
    return this.deps.userDataPath
  }

  botFolder(bot: Pick<Bot, 'folder'>): string {
    return serviceBotFolder(this.deps, bot)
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
    return serviceIsBotFolderContained(this.deps, bot)
  }

  async botProjectKeys(bot: Bot): Promise<string[]> {
    return serviceBotProjectKeys(this.deps, bot)
  }

  async resolveBotScope(input: {
    botId: string
    projectKey?: string
    workspaceId?: string
    sessionRole?: MemorySessionRole
    actorId?: string
  }) {
    return resolveServiceBotScope(this.deps, this.scopeResolver, input)
  }

  resolveCallerBotId(callerSessionId: string | null | undefined): string | null {
    if (!callerSessionId) {
      return null
    }
    return this.deps.bots().find((bot) => bot.chatSessionId === callerSessionId)?.id ?? null
  }

  resolveProjectLink(
    bot: Bot,
    projectKey: string,
    binding?: ProviderLinkBinding
  ): Promise<'ro' | 'rw' | null> {
    return resolveProviderProjectLink(this.registry, bot, projectKey, binding)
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

  resolveWorkerMemoryTools(
    input: Parameters<WorkerMemoryHost['resolveWorkerMemoryTools']>[0]
  ): Promise<SessionMcpTools> {
    return this.workers.resolveWorkerMemoryTools(input)
  }

  defaultActorId(): string {
    return this.deps.defaultActorId?.()?.trim() || 'owner'
  }

  resolveDispatchAccess(
    trust: DispatchAccessTrust,
    dispatchId: string
  ): Promise<DispatchAccessResult> {
    return resolveDispatchAccessFor(
      {
        ...this.deps,
        getWorkerMemoryBinding: (sessionId) => this.getWorkerMemoryBinding(sessionId),
        getDispatchBinding: (dispatchId) => this.dispatchBindings.get(dispatchId),
        resolveProjectLink: (bot, projectKey, binding) =>
          binding
            ? this.resolveProjectLink(bot, projectKey, binding)
            : this.resolveProjectLink(bot, projectKey)
      },
      trust,
      dispatchId
    )
  }

  async resolveDispatchMemoryTools(input: {
    trust: DispatchAccessTrust
    dispatchId: string
    ttlMs?: number
    keepFor?: ToolRelayKeep
  }): Promise<DispatchMemoryToolsResult> {
    return resolveDispatchMemoryToolsFor(
      {
        resolveDispatchAccess: (trust, dispatchId) => this.resolveDispatchAccess(trust, dispatchId),
        registry: this.registry,
        relay: this.relay
      },
      input
    )
  }

  dispose(): void {
    this.registry.dispose()
    this.workers.bindings.clear()
    this.workers.channels.clear()
    this.dispatchBindings.clear()
  }
}
