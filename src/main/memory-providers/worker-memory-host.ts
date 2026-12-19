import type { Bot } from '../../shared/bot-types'
import type { MemorySessionRole } from '../../shared/memory-providers/memory-provider-schemas'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import type { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import type { MemoryRuntimeCoordinator } from './memory-runtime-coordinator'
import type { ScopeResolver } from './scope-resolver'
import type { DispatchMemoryBindingRecord } from './memory-dispatch-bindings'
import {
  WorkerMemoryBindingRegistry,
  type BindWorkerMemoryInput,
  type WorkerMemoryBinding
} from './worker-memory-bindings'
import {
  WorkerTerminalMemoryChannelRegistry,
  type WorkerTerminalMemoryChannel
} from './worker-terminal-memory-channels'
import {
  activateTerminalChannel,
  getActiveTerminalChannel,
  revokeTerminalChannelByHandle,
  revokeTerminalChannelBySession,
  type TerminalChannelOpsHost
} from './worker-terminal-memory-ops'
import {
  resolveWorkerTerminalMemoryTools,
  type ResolveWorkerMemoryToolsInput
} from './worker-memory-tools'
import {
  adoptWorkerTerminalMemoryForHost,
  releaseWorkerMemoryTerminalForHost,
  type WorkerTerminalMemoryHostAccess
} from './worker-terminal-memory-host'

export type MemoryProviderRelay = Pick<BotToolRelay, 'grantMemoryScope'> &
  Partial<
    Pick<
      BotToolRelay,
      'revokeMemorySession' | 'revokeMemoryOwner' | 'revokeMemoryProvider' | 'revokeMemoryChannel'
    >
  >

export type WorkerMemoryHostInput = {
  bots: () => readonly Bot[]
  getTerminalProcessIncarnation?: (terminalHandle: string) => string | null
  relay: MemoryProviderRelay
  coordinator: MemoryRuntimeCoordinator
  registry: MemoryProviderRegistry
  scopeResolver: ScopeResolver
  resolveDispatchBotId: (dispatchId: string) => string | null
  recordDispatchBinding?: (binding: DispatchMemoryBindingRecord) => void
}

export class WorkerMemoryHost {
  readonly bindings = new WorkerMemoryBindingRegistry()
  readonly channels = new WorkerTerminalMemoryChannelRegistry()

  constructor(private readonly host: WorkerMemoryHostInput) {}

  getWorkerMemoryBinding(
    sessionId: string,
    lineageRootId?: string
  ): WorkerMemoryBinding | undefined {
    return this.bindings.findForSession(sessionId, lineageRootId)
  }

  markWorkerMemoryToolsUnavailable(
    sessionId: string,
    reason: string
  ): WorkerMemoryBinding | undefined {
    return this.bindings.markToolsUnavailable(sessionId, reason)
  }

  workerMemoryExpected(botId: string | null | undefined): boolean {
    if (!botId) {
      return false
    }
    const bot = this.host.bots().find((entry) => entry.id === botId)
    return Boolean(bot?.externalMemory?.on && bot.externalMemory.providerId)
  }

  async bindWorkerMemory(input: BindWorkerMemoryInput): Promise<WorkerMemoryBinding> {
    const trustedBotId = this.host.resolveDispatchBotId(input.dispatchId)
    if (input.botId && input.botId !== trustedBotId) {
      throw new Error('Worker memory binding bot does not match trusted dispatch identity')
    }
    const checkedInput = { ...input, botId: trustedBotId }
    const existing = this.bindings.get(checkedInput.sessionId)
    if (
      existing?.active &&
      existing.dispatchId === checkedInput.dispatchId &&
      existing.botId === checkedInput.botId
    ) {
      return existing
    }
    if (existing?.active) {
      await this.endWorkerBinding(existing, 'superseded')
    }
    const binding = this.bindings.bind(checkedInput)
    const bot = this.host.bots().find((entry) => entry.id === binding.botId)
    if (bot) {
      await this.host.coordinator.notifySessionLifecycle('start', {
        sessionId: binding.sessionId,
        workspaceId: binding.worktreeId ?? folderWorkspaceKey(bot.folderWorkspaceId),
        launchDirectory: binding.launchDirectory,
        sessionRole: 'worker-dispatch'
      })
    }
    return binding
  }

  async releaseWorkerMemorySession(
    sessionId: string | null | undefined,
    options?: { lineageRootId?: string; reason?: string }
  ): Promise<void> {
    if (!sessionId) {
      return
    }
    const binding = this.bindings.findForSession(sessionId, options?.lineageRootId)
    if (binding?.active) {
      await this.endWorkerBinding(binding, options?.reason ?? 'released')
      return
    }
    await this.drainPendingRetains(sessionId, binding?.botId)
    this.host.relay.revokeMemorySession?.(sessionId)
  }

  async endSessionMemory(
    sessionId: string,
    input: {
      workspaceId: string
      lineageRootId?: string
      launchDirectory?: string
      sessionRole?: MemorySessionRole
      reason?: string
    }
  ): Promise<void> {
    const binding = this.bindings.findForSession(sessionId, input.lineageRootId)
    if (binding?.active) {
      await this.endWorkerBinding(binding, input.reason ?? 'session_ended')
      return
    }
    await this.drainPendingRetains(sessionId, binding?.botId)
    this.host.relay.revokeMemorySession?.(sessionId)
    await this.host.coordinator.notifySessionLifecycle('end', {
      sessionId,
      ...(input.lineageRootId ? { lineageRootId: input.lineageRootId } : {}),
      workspaceId: input.workspaceId,
      ...(input.launchDirectory ? { launchDirectory: input.launchDirectory } : {}),
      ...(input.sessionRole ? { sessionRole: input.sessionRole } : {})
    })
  }

  async releaseWorkerMemoryDispatch(dispatchId: string, reason = 'released'): Promise<void> {
    for (const binding of this.bindings
      .listActive()
      .filter((entry) => entry.dispatchId === dispatchId)) {
      await this.endWorkerBinding(binding, reason)
    }
  }

  async releaseWorkerMemoryTerminal(
    terminalHandle: string,
    options?: { exceptDispatchId?: string; reason?: string }
  ): Promise<void> {
    await releaseWorkerMemoryTerminalForHost(this.terminalHostAccess(), terminalHandle, options)
  }

  async revokeWorkerMemoryBot(botId: string, reason = 'bot_revoked'): Promise<void> {
    for (const binding of this.bindings.listActive().filter((entry) => entry.botId === botId)) {
      await this.endWorkerBinding(binding, reason)
    }
    for (const channel of this.channels.revokeBot(botId, reason)) {
      this.host.relay.revokeMemoryChannel?.(channel.id)
    }
    this.host.relay.revokeMemoryOwner?.(botId)
  }

  async revokeWorkerMemoryProvider(providerId: string, reason = 'provider_revoked'): Promise<void> {
    for (const binding of this.bindings.listActive()) {
      const bot = this.host.bots().find((entry) => entry.id === binding.botId)
      if (bot?.externalMemory?.providerId === providerId) {
        await this.endWorkerBinding(binding, reason)
      }
    }
    for (const channel of this.channels.revokeProvider(providerId, reason)) {
      this.host.relay.revokeMemoryChannel?.(channel.id)
    }
    this.host.relay.revokeMemoryProvider?.(providerId)
  }

  getActiveWorkerTerminalMemoryChannel(
    terminalHandle: string
  ): WorkerTerminalMemoryChannel | undefined {
    return getActiveTerminalChannel(this.terminalOps(), terminalHandle)
  }

  activateWorkerTerminalMemoryChannel(
    terminalHandle: string,
    processHandle = terminalHandle
  ): void {
    activateTerminalChannel(this.terminalOps(), terminalHandle, processHandle)
  }

  revokeWorkerTerminalMemoryChannelByHandle(
    terminalHandle: string,
    reason = 'terminal_closed'
  ): void {
    revokeTerminalChannelByHandle(this.terminalOps(), terminalHandle, reason)
  }

  revokeWorkerTerminalMemoryChannelBySession(sessionId: string, reason: string): void {
    revokeTerminalChannelBySession(this.terminalOps(), sessionId, reason)
  }

  private terminalOps(): TerminalChannelOpsHost {
    return {
      bindings: this.bindings,
      channels: this.channels,
      relay: this.host.relay,
      getTerminalProcessIncarnation: this.host.getTerminalProcessIncarnation
    }
  }

  async adoptWorkerTerminalMemory(input: {
    dispatchId: string
    sessionId: string
    botId: string | null
    agent?: string
    worktreeId?: string
    terminalHandle: string
  }): Promise<{ warning?: string; channelContinued: boolean; botId: string | null }> {
    return adoptWorkerTerminalMemoryForHost(this.terminalHostAccess(), input)
  }

  resolveWorkerMemoryTools(input: ResolveWorkerMemoryToolsInput): Promise<SessionMcpTools> {
    return resolveWorkerTerminalMemoryTools(
      {
        ...this.host,
        bindings: this.bindings,
        channels: this.channels
      },
      input
    )
  }

  private async endWorkerBinding(binding: WorkerMemoryBinding, reason: string): Promise<void> {
    await this.drainPendingRetains(binding.sessionId, binding.botId)
    const bot = this.host.bots().find((entry) => entry.id === binding.botId)
    const lifecycleInput = {
      sessionId: binding.sessionId,
      workspaceId: binding.worktreeId ?? (bot ? folderWorkspaceKey(bot.folderWorkspaceId) : ''),
      launchDirectory: binding.launchDirectory,
      sessionRole: 'worker-dispatch' as const
    }
    const snapshot = bot
      ? this.host.scopeResolver
          .resolve(lifecycleInput, 'runtime', { allowSettledBinding: true })
          .catch(() => null)
      : Promise.resolve(null)
    const revoked = this.bindings.revokeBinding(binding, reason)
    if (!revoked) {
      return
    }
    this.host.relay.revokeMemorySession?.(binding.sessionId)
    if (bot) {
      await this.host.coordinator.notifySessionLifecycle('end', lifecycleInput, await snapshot)
    }
  }

  private async drainPendingRetains(sessionId: string, botId?: string | null): Promise<void> {
    const bot = botId ? this.host.bots().find((entry) => entry.id === botId) : undefined
    const providerId = bot?.externalMemory?.providerId
    const retainTimeoutMs = providerId
      ? this.host.registry.getEntry(providerId)?.retainTimeoutMs
      : undefined
    await this.host.coordinator.waitForPendingRetains(
      sessionId,
      Math.min(retainTimeoutMs ?? 5_000, 5_000)
    )
  }

  private terminalHostAccess(): WorkerTerminalMemoryHostAccess {
    return {
      bindings: this.bindings,
      channels: this.channels,
      relay: this.host.relay,
      getTerminalProcessIncarnation: this.host.getTerminalProcessIncarnation,
      resolveDispatchBotId: this.host.resolveDispatchBotId,
      bindWorkerMemory: (input) => this.bindWorkerMemory(input),
      endWorkerBinding: (binding, reason) => this.endWorkerBinding(binding, reason),
      workerMemoryExpected: (botId) => this.workerMemoryExpected(botId),
      markWorkerMemoryToolsUnavailable: (sessionId, reason) =>
        this.markWorkerMemoryToolsUnavailable(sessionId, reason)
    }
  }
}
