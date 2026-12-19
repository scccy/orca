import type {
  MemoryProviderGlobalTakeoverStatus as GlobalTakeoverStatus,
  MemoryProviderPrBotProject,
  PublicMemoryProviderInfo,
  SharedKnowledgeProjectKbInfo
} from '../../../../../../shared/memory-providers'
import { makeProvider, type V2FakeCall } from './memory-v2-test-fixtures'
import { NOT_HANDLED, runBankMethod } from './memory-v2-test-server-bank'

export type V2FakeState = {
  providers: PublicMemoryProviderInfo[]
  projectKbs: SharedKnowledgeProjectKbInfo[]
  prBots: MemoryProviderPrBotProject[]
  delegation: { delegateBotId: string | null }
  takeover: GlobalTakeoverStatus
  botSecretsByBot: Record<string, Record<string, boolean>>
  failures: Record<string, string>
  failuresByKey?: Record<string, string>
  calls: V2FakeCall[]
  directoryKeys?: Record<string, string>
  botBankIds?: Record<string, string>
  noopBind?: boolean
  noopUnbind?: boolean
}

export const WRITE_METHODS = new Set([
  'memoryProviders.setEnabled',
  'memoryProviders.updateAdminConfig',
  'memoryProviders.setDelegation',
  'memoryProviders.setGlobalTakeover',
  'memoryProviders.provisionBotKey',
  'memoryProviders.updateBotSecrets',
  'memoryProviders.initializeAuthorizedBots',
  'memoryProviders.previewMigration',
  'memoryProviders.confirmMigration',
  'memoryProviders.cancelMigration',
  'memoryProviders.syncProjectKb',
  'memoryProviders.grantPrBotProject',
  'memoryProviders.revokePrBotProject',
  'memoryProviders.bindProjectKb',
  'memoryProviders.unbindProjectKb',
  'memoryProviders.deleteProjectKb'
])

export function makeTakeoverStatus(
  overrides: Partial<GlobalTakeoverStatus> = {}
): GlobalTakeoverStatus {
  return { active: false, canEnable: true, blockers: [], bots: [], ...overrides }
}

export function createFakeV2Server(init: Partial<V2FakeState> = {}): {
  state: V2FakeState
  invoke: (target: unknown, method: string, params?: Record<string, unknown>) => Promise<unknown>
} {
  const state: V2FakeState = {
    providers: [makeProvider()],
    projectKbs: [],
    prBots: [],
    delegation: { delegateBotId: null },
    takeover: makeTakeoverStatus(),
    botSecretsByBot: {},
    failures: {},
    calls: [],
    ...init
  }
  const invoke = async (
    _target: unknown,
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<unknown> => {
    state.calls.push({ method, params })
    const botId = typeof params.botId === 'string' ? params.botId : null
    const failure =
      (botId ? state.failuresByKey?.[`${method}:${botId}`] : undefined) ?? state.failures[method]
    if (failure) {
      throw new Error(failure)
    }
    const bankResult = runBankMethod(state, method, params)
    if (bankResult !== NOT_HANDLED) {
      return bankResult
    }
    switch (method) {
      case 'memoryProviders.list': {
        if (!botId) {
          return { providers: state.providers }
        }
        const secretMap = state.botSecretsByBot[botId]
        return {
          providers: state.providers.map((provider) => ({
            ...provider,
            botSecretConfigured: secretMap ?? provider.botSecretConfigured
          }))
        }
      }
      case 'memoryProviders.getGlobalTakeover':
        return state.takeover
      case 'memoryProviders.setGlobalTakeover': {
        state.takeover = { ...state.takeover, active: params.enabled === true }
        return state.takeover
      }
      case 'memoryProviders.getDelegation':
        return { ...state.delegation, allowedOperations: [] }
      case 'memoryProviders.setDelegation': {
        state.delegation = {
          delegateBotId: typeof params.delegateBotId === 'string' ? params.delegateBotId : null
        }
        return { ...state.delegation, allowedOperations: [] }
      }
      case 'memoryProviders.listProjectKbs': {
        const projectKey = typeof params.projectKey === 'string' ? params.projectKey : null
        const linkedBotId = typeof params.botId === 'string' ? params.botId : null
        const kbs = state.projectKbs.filter(
          (kb) =>
            (!projectKey || kb.projectKey === projectKey) &&
            (!linkedBotId || kb.linkedBotIds.includes(linkedBotId))
        )
        return { supported: true, kbs }
      }
      case 'memoryProviders.listPrBots':
        return { projects: state.prBots.map((entry) => ({ ...entry })) }
      case 'memoryProviders.grantPrBotProject': {
        const targetBot = String(params.botId)
        const projectKey = String(params.projectKey)
        const existingOther = state.prBots.find(
          (entry) => entry.botId === targetBot && entry.projectKey !== projectKey
        )
        if (existingOther) {
          throw new Error(`PRBot is already authorized for project "${existingOther.projectKey}"`)
        }
        const exists = state.prBots.some(
          (entry) => entry.botId === targetBot && entry.projectKey === projectKey
        )
        if (!exists) {
          state.prBots.push({ botId: targetBot, projectKey, grantedAt: Date.now() })
        }
        return {
          created: !exists,
          project: { botId: targetBot, projectKey, grantedAt: Date.now() }
        }
      }
      case 'memoryProviders.revokePrBotProject': {
        const targetBot = String(params.botId)
        const projectKey = String(params.projectKey)
        state.prBots = state.prBots.filter(
          (entry) => !(entry.botId === targetBot && entry.projectKey === projectKey)
        )
        return { revoked: true, projectKey }
      }
      case 'memoryProviders.setEnabled': {
        state.providers = state.providers.map((provider) =>
          provider.descriptor.id === params.providerId
            ? { ...provider, enabled: params.enabled === true }
            : provider
        )
        return { provider: state.providers.find((p) => p.descriptor.id === params.providerId) }
      }
      case 'memoryProviders.updateAdminConfig':
        return { provider: state.providers[0] }
      case 'memoryProviders.diagnose':
        return {
          providerId: String(params.providerId),
          enabled: true,
          status: { ok: true, state: 'connected' },
          classification: 'connected',
          capabilities: { declared: ['autoInject'], supported: ['autoInject'] }
        }
      case 'memoryProviders.provisionBotKey':
        return {
          botId: botId ?? '',
          providerId: String(params.providerId ?? state.providers[0]?.descriptor.id ?? ''),
          provisioned: true,
          configuredKeys: ['bot_key']
        }
      case 'memoryProviders.updateBotSecrets':
        return {
          botId: botId ?? '',
          providerId: String(params.providerId ?? state.providers[0]?.descriptor.id ?? ''),
          botSecretConfigured: {}
        }
      case 'memoryProviders.initializeAuthorizedBots': {
        const selected =
          (params.selectedBotIds as string[] | undefined) ??
          (params.botIds as string[] | undefined) ??
          []
        return {
          providerId: String(params.providerId),
          supported: true,
          capabilitiesDeclared: ['autoProvisionBotKey'],
          results: selected.map((id) => ({
            botId: id,
            botName: id,
            status: 'provisioned',
            authorization: 'explicitly_selected',
            retryable: false
          })),
          summary: {
            total: selected.length,
            provisioned: selected.length,
            alreadyInitialized: 0,
            failed: 0
          }
        }
      }
      case 'memoryProviders.describeBotScopes':
        return {
          providerId: String(params.providerId ?? 'acme-mem'),
          ctx: {
            botId: botId ?? '',
            botName: '',
            actorId: 'owner',
            sessionId: 'session',
            lineageRootId: 'root',
            sessionRole: 'chat',
            permissions: {
              botPrivate: true,
              botProject: true,
              projectShared: true,
              sessionScratch: true
            }
          },
          scopes: []
        }
      case 'memoryProviders.listFieldOptions':
        return { options: [] }
      case 'memoryProviders.previewMigration':
        return {
          providerId: String(params.providerId),
          supported: true,
          capabilitiesDeclared: ['nativeMemoryMigration'],
          source: 'native-memory',
          bots: []
        }
      default:
        return {}
    }
  }
  return { state, invoke }
}
