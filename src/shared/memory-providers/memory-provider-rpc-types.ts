import type {
  MemoryProviderConfigFieldOption,
  MemoryProviderConfigValue,
  MemoryProviderDescriptor,
  MemoryProviderStatus,
  MemoryRecallItem,
  MemoryScopeBinding,
  MemoryScopeContext,
  SharedKnowledgeProjectKbInfo
} from './memory-provider-schemas'
import type { MemoryProviderDiagnosisClass } from './memory-provider-diagnostics'

export type MemoryProviderWorkerState =
  | 'inactive'
  | 'running'
  | 'restarting'
  | 'errored'
  | 'builtin'

export type PublicMemoryProviderInfo = {
  descriptor: MemoryProviderDescriptor
  enabled: boolean
  adminConfig: Record<string, MemoryProviderConfigValue>
  adminSecretConfigured: Record<string, boolean>
  workerState: MemoryProviderWorkerState
  pluginKey: string | null
  recallTimeoutMs: number
  retainTimeoutMs: number
  botSecretConfigured?: Record<string, boolean>
  capabilitiesDeclared?: boolean
}

export type MemoryProviderDelegation = {
  delegateBotId: string | null
  allowedOperations: string[]
  updatedAt?: number
}

export type MemoryProviderDiagnoseCapabilities = {
  declared: boolean
  supported: string[]
}

export type MemoryProviderDiagnoseResult = {
  providerId: string
  enabled: boolean
  status: MemoryProviderStatus
  classification?: MemoryProviderDiagnosisClass
  capabilities?: MemoryProviderDiagnoseCapabilities
}

export type MemoryProviderDescribeBotScopesResult = {
  providerId: string
  ctx: MemoryScopeContext
  scopes: MemoryScopeBinding[]
}

export type MemoryProviderProvisionBotKeyRpcResult = {
  botId: string
  providerId: string
  provisioned: boolean
  configuredKeys: string[]
}

export type MemoryProviderInitializeBotStatus = 'provisioned' | 'already_initialized' | 'failed'

export type MemoryProviderInitializeBotResult = {
  botId: string
  botName: string
  status: MemoryProviderInitializeBotStatus
  configuredKeys?: string[]
  failureKind?: MemoryProviderDiagnosisClass
  message?: string
  retryable?: boolean
  authorization?: 'previously_authorized' | 'explicitly_selected'
}

export type MemoryProviderInitializeSummary = {
  total: number
  provisioned: number
  alreadyInitialized: number
  failed: number
}

export type MemoryProviderInitializeAuthorizedBotsResult = {
  providerId: string
  supported: boolean
  capabilitiesDeclared: boolean
  results: MemoryProviderInitializeBotResult[]
  summary: MemoryProviderInitializeSummary
}

export type MemoryProviderUpdateBotSecretsResult = {
  botId: string
  providerId: string
  botSecretConfigured: Record<string, boolean>
}

export type MemoryProviderListProjectKbsResult = {
  supported: boolean
  kbs: SharedKnowledgeProjectKbInfo[]
}

export type MemoryProviderSyncProjectKbResult = {
  providerId: string
  projectKey: string
  created?: boolean
  kbId: string
  ingestedCount: number
  linked: boolean
}

export type MemoryProviderTestRecallResult = {
  providerId: string
  ctx: MemoryScopeContext
  tookMs: number
  items: MemoryRecallItem[]
  formattedContext?: string
}

export type MemoryProviderListFieldOptionsResult = {
  options: MemoryProviderConfigFieldOption[]
}
