import {
  DEFAULT_MEMORY_RECALL_TIMEOUT_MS,
  DEFAULT_MEMORY_RETAIN_TIMEOUT_MS,
  type PluginMemoryProviderContribution
} from '../../shared/plugins/contributions/plugin-memory-provider-contribution'
import type {
  MemoryProvider,
  MemoryProviderWorkerMethod
} from '../../shared/memory-providers/memory-provider-interface'
import {
  MemoryProviderDescriptorSchema,
  type MemoryProviderCapabilities,
  type MemoryProviderConfigValue,
  type MemoryProviderDescriptor
} from '../../shared/memory-providers/memory-provider-schemas'
import type { DiscoveredPlugin, ValidDiscoveredPlugin } from '../plugins/discovery/plugin-discovery'
import type { PluginWorkerHandle } from '../plugins/workers/parent-process/plugin-host-process-types'
import type { PluginRunState } from '../plugins/workers/worker-supervision/plugin-supervisor'
import type { MemoryProviderConfigStore } from './memory-provider-config-store'
import type { MemoryCredentialStore } from './memory-credential-store'
import { resolveMemoryRecallTimeoutMs } from './memory-turn-payloads'

export type MemoryProviderPluginHost = {
  getDiscovered(): readonly DiscoveredPlugin[]
  isApprovedPlugin(plugin: ValidDiscoveredPlugin): boolean
  ensureWorker(plugin: ValidDiscoveredPlugin): Promise<PluginWorkerHandle>
  runningWorker?(pluginKey: string): PluginWorkerHandle | null
  workerState(pluginKey: string): { state: PluginRunState; restarts: number }
  onChanged(listener: () => void): () => void
}

export type RegisteredMemoryProviderEntry = {
  provider: MemoryProvider
  pluginKey: string | null
  recallTimeoutMs: number
  retainTimeoutMs: number
  source: 'plugin' | 'builtin'
  capabilitiesDeclared: boolean
}

export type PublicMemoryProviderInfo = {
  descriptor: MemoryProviderDescriptor
  enabled: boolean
  adminConfig: Record<string, MemoryProviderConfigValue>
  adminSecretConfigured: Record<string, boolean>
  workerState: PluginRunState | 'builtin'
  pluginKey: string | null
  recallTimeoutMs: number
  retainTimeoutMs: number
  capabilitiesDeclared: boolean
}

const DEFAULT_CAPABILITIES: MemoryProviderCapabilities = {
  autoInject: true,
  autoRetain: true,
  sharedKnowledgeBase: false,
  autoProvisionBotKey: false
}

function descriptorFromContribution(
  plugin: ValidDiscoveredPlugin,
  contribution: PluginMemoryProviderContribution
): MemoryProviderDescriptor {
  return {
    id: contribution.id,
    pluginId: plugin.pluginKey,
    name: contribution.name,
    version: plugin.manifest.version,
    summary: contribution.summary ?? plugin.manifest.description ?? '',
    capabilities: contribution.capabilities ?? DEFAULT_CAPABILITIES,
    adminConfigSchema: contribution.adminConfigSchema ?? [],
    botConfigSchema: contribution.botConfigSchema ?? [],
    ...(contribution.dshConflictHooks ? { dshConflictHooks: contribution.dshConflictHooks } : {})
  }
}

export class MemoryProviderRegistry {
  private readonly directProviders = new Map<string, RegisteredMemoryProviderEntry>()
  private readonly pluginProviders = new Map<string, RegisteredMemoryProviderEntry>()
  private pluginHost: MemoryProviderPluginHost | null = null
  private stopPluginListener: (() => void) | null = null

  constructor(
    private readonly configStore: MemoryProviderConfigStore,
    private readonly credentialStore: MemoryCredentialStore
  ) {}

  bindPluginService(host: MemoryProviderPluginHost | null): void {
    this.stopPluginListener?.()
    this.stopPluginListener = null
    this.pluginHost = host
    if (!host) {
      this.pluginProviders.clear()
      return
    }
    this.syncFromPluginHost()
    this.stopPluginListener = host.onChanged(() => {
      this.syncFromPluginHost()
    })
  }

  registerProvider(
    provider: MemoryProvider,
    options?: { recallTimeoutMs?: number; retainTimeoutMs?: number }
  ): () => void {
    const id = provider.descriptor.id
    this.directProviders.set(id, {
      provider,
      pluginKey: provider.descriptor.pluginId,
      recallTimeoutMs: options?.recallTimeoutMs ?? DEFAULT_MEMORY_RECALL_TIMEOUT_MS,
      retainTimeoutMs: options?.retainTimeoutMs ?? DEFAULT_MEMORY_RETAIN_TIMEOUT_MS,
      source: 'builtin',
      capabilitiesDeclared: true
    })
    return () => {
      const current = this.directProviders.get(id)
      if (current?.provider === provider) {
        this.directProviders.delete(id)
      }
    }
  }

  unregisterProvider(providerId: string): void {
    this.directProviders.delete(providerId)
  }

  syncFromPluginHost(): void {
    this.pluginProviders.clear()
    if (!this.pluginHost) {
      return
    }
    for (const discovered of this.pluginHost.getDiscovered()) {
      if ('error' in discovered || !this.pluginHost.isApprovedPlugin(discovered)) {
        continue
      }
      for (const contribution of discovered.manifest.contributes.memoryProviders) {
        if (this.pluginProviders.has(contribution.id)) {
          console.warn(
            `[memory-providers] duplicate memory provider id "${contribution.id}" from ${discovered.pluginKey}; ignoring`
          )
          continue
        }
        const entry = this.createPluginProviderEntry(discovered, contribution)
        this.pluginProviders.set(contribution.id, entry)
      }
    }
  }

  getEntry(providerId: string): RegisteredMemoryProviderEntry | null {
    return this.directProviders.get(providerId) ?? this.pluginProviders.get(providerId) ?? null
  }

  getProvider(providerId: string): MemoryProvider | null {
    return this.getEntry(providerId)?.provider ?? null
  }

  async isEnabled(providerId: string): Promise<boolean> {
    if (!this.getEntry(providerId)) {
      return false
    }
    return this.configStore.isEnabled(providerId)
  }

  async getActiveProvider(providerId: string): Promise<RegisteredMemoryProviderEntry | null> {
    const entry = this.getEntry(providerId)
    if (!entry) {
      return null
    }
    if (!(await this.configStore.isEnabled(providerId))) {
      return null
    }
    return entry
  }

  async listEntries(): Promise<PublicMemoryProviderInfo[]> {
    const allIds = new Set([...this.directProviders.keys(), ...this.pluginProviders.keys()])
    const results: PublicMemoryProviderInfo[] = []
    for (const id of allIds) {
      const info = await this.getPublicInfo(id)
      if (info) {
        results.push(info)
      }
    }
    return results
  }

  async getPublicInfo(providerId: string): Promise<PublicMemoryProviderInfo | null> {
    const entry = this.getEntry(providerId)
    if (!entry) {
      return null
    }
    const { descriptor } = entry.provider
    const secretKeys = descriptor.adminConfigSchema
      .filter((field) => field.secret)
      .map((field) => field.key)
    const [enabled, adminConfig, adminSecretConfigured] = await Promise.all([
      this.configStore.isEnabled(providerId),
      this.configStore.getAdminConfig(providerId),
      this.credentialStore.getAdminSecretConfigured(providerId, secretKeys)
    ])
    const workerState =
      entry.source === 'plugin' && entry.pluginKey && this.pluginHost
        ? this.pluginHost.workerState(entry.pluginKey).state
        : ('builtin' as const)
    return {
      descriptor,
      enabled,
      adminConfig,
      adminSecretConfigured,
      workerState,
      pluginKey: entry.pluginKey,
      recallTimeoutMs: entry.recallTimeoutMs,
      retainTimeoutMs: entry.retainTimeoutMs,
      capabilitiesDeclared: entry.capabilitiesDeclared
    }
  }

  async resolveAuthFor(providerId: string, botId?: string) {
    const [adminConfig, adminSecrets, botSecrets] = await Promise.all([
      this.configStore.getAdminConfig(providerId),
      this.credentialStore.getAdminSecretsInternal(providerId),
      botId ? this.credentialStore.getBotSecretsInternal(botId, providerId) : Promise.resolve({})
    ])
    return { adminConfig, adminSecrets, botSecrets }
  }

  dispose(): void {
    this.stopPluginListener?.()
    this.stopPluginListener = null
    this.pluginProviders.clear()
  }

  private createPluginProviderEntry(
    plugin: ValidDiscoveredPlugin,
    contribution: PluginMemoryProviderContribution
  ): RegisteredMemoryProviderEntry {
    const recallTimeoutMs = contribution.recallTimeoutMs ?? DEFAULT_MEMORY_RECALL_TIMEOUT_MS
    const retainTimeoutMs = contribution.retainTimeoutMs ?? DEFAULT_MEMORY_RETAIN_TIMEOUT_MS
    let liveDescriptor = descriptorFromContribution(plugin, contribution)
    let descriptorSynced = false

    const invoke = async <T>(
      method: MemoryProviderWorkerMethod,
      payload: unknown,
      timeoutMs: number
    ): Promise<T> => {
      if (!this.pluginHost || !this.pluginHost.isApprovedPlugin(plugin)) {
        throw new Error(`memory provider plugin ${plugin.pluginKey} is unavailable`)
      }
      const handle = await this.pluginHost.ensureWorker(plugin)
      if (!handle.callMemoryProvider) {
        throw new Error(`plugin worker ${plugin.pluginKey} does not support memoryProvider calls`)
      }
      if (!descriptorSynced && method !== 'getDescriptor') {
        descriptorSynced = true
        void handle
          .callMemoryProvider(contribution.id, 'getDescriptor', undefined, 2_000)
          .then((raw) => {
            const parsed = MemoryProviderDescriptorSchema.safeParse(raw)
            if (parsed.success) {
              liveDescriptor = {
                ...parsed.data,
                pluginId: plugin.pluginKey
              }
            }
          })
          .catch(() => undefined)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: boundary caller validates result shape.
      return (await handle.callMemoryProvider(contribution.id, method, payload, timeoutMs)) as T
    }

    const provider: MemoryProvider = {
      get descriptor() {
        return liveDescriptor
      },
      getStatus: (ctxOrInput) => invoke('getStatus', ctxOrInput, recallTimeoutMs),
      describeScopes: (ctx, auth) =>
        invoke('describeScopes', auth ? { ctx, auth } : ctx, recallTimeoutMs),
      listFieldOptions: (input) => invoke('listFieldOptions', input, recallTimeoutMs),
      onSessionStart: (ctx, auth) => invoke('onSessionStart', { ctx, auth }, recallTimeoutMs),
      beforeTurn: (input) =>
        invoke('beforeTurn', input, resolveMemoryRecallTimeoutMs(recallTimeoutMs, input.auth)),
      afterTurn: (input) => invoke('afterTurn', input, retainTimeoutMs),
      beforeCompaction: (input) => invoke('beforeCompaction', input, retainTimeoutMs),
      onSessionEnd: (ctx, auth) => invoke('onSessionEnd', { ctx, auth }, retainTimeoutMs),
      getSessionMcpConfig: (ctx, auth) =>
        invoke('getSessionMcpConfig', { ctx, auth }, recallTimeoutMs),
      provisionBotKey: (input) => invoke('provisionBotKey', input, retainTimeoutMs),
      recall: (input) => invoke('recall', input, recallTimeoutMs),
      write: (input) => invoke('write', input, retainTimeoutMs),
      forget: (input) => invoke('forget', input, retainTimeoutMs),
      browse: (input) => invoke('browse', input, recallTimeoutMs),
      sharedKnowledge: {
        ensureProjectKB: (input) =>
          invoke('sharedKnowledge.ensureProjectKB', input, retainTimeoutMs),
        ingestProjectDocs: (input) =>
          invoke('sharedKnowledge.ingestProjectDocs', input, Math.max(retainTimeoutMs, 30_000)),
        linkBotToProjectKB: (input) =>
          invoke('sharedKnowledge.linkBotToProjectKB', input, retainTimeoutMs),
        unlinkBotFromProjectKB: (input) =>
          invoke('sharedKnowledge.unlinkBotFromProjectKB', input, retainTimeoutMs),
        listLinkedKBs: (input) => invoke('sharedKnowledge.listLinkedKBs', input, recallTimeoutMs)
      }
    }

    return {
      provider,
      pluginKey: plugin.pluginKey,
      recallTimeoutMs,
      retainTimeoutMs,
      source: 'plugin',
      capabilitiesDeclared: contribution.capabilities !== undefined
    }
  }
}
