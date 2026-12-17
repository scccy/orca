import type {
  MemoryProviderConfigFieldOption,
  MemoryProviderConfigValue,
  MemoryProviderDescriptor,
  MemoryProviderPrBotAuthorization,
  MemoryProviderStatus,
  MemoryRecallItem,
  MemoryScopeBinding,
  MemoryScopeContext,
  SharedKnowledgeDocument,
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

export type MemoryProviderMigrationFailureKind =
  | 'unreachable'
  | 'invalid_credentials'
  | 'missing_capability'
  | 'stale_preview'
  | 'expired_preview'
  | 'not_authorized'
  | 'unsupported'
  | 'provider_disabled'
  | 'no_source'
  | 'source_unreadable'
  | 'provider_error'
  | 'recall_unverified'

export type MemoryProviderMigrationSourceFile = {
  path: string
  bytes: number
  chars: number
  sha256: string
}

export type MemoryProviderMigrationSourceSummary = {
  files: MemoryProviderMigrationSourceFile[]
  totalFiles: number
  totalChars: number
  totalBytes: number
  digest: string
}

export type MemoryProviderMigrationPreviewBot = {
  botId: string
  botName: string
  authorized: boolean
  status: 'ready' | 'blocked' | 'already_migrated'
  blockers: string[]
  source: MemoryProviderMigrationSourceSummary
  previewToken?: string
  expiresAt?: number
}

export type MemoryProviderMigrationPreviewResult = {
  providerId: string
  supported: boolean
  capabilitiesDeclared: boolean
  source: 'native-memory'
  bots: MemoryProviderMigrationPreviewBot[]
}

export type MemoryProviderMigrationRecallVerification = {
  verified: boolean
  query?: string
  matchedCount?: number
}

export type MemoryProviderMigrationBotResult = {
  botId: string
  botName: string
  status: 'migrated' | 'already_migrated' | 'failed' | 'skipped'
  filesImported?: number
  charsImported?: number
  recallVerification?: MemoryProviderMigrationRecallVerification
  failureKind?: MemoryProviderMigrationFailureKind
  message?: string
  retryable?: boolean
}

export type MemoryProviderMigrationConfirmResult = {
  providerId: string
  results: MemoryProviderMigrationBotResult[]
  summary: {
    total: number
    migrated: number
    alreadyMigrated: number
    failed: number
    skipped: number
  }
}

export type MemoryProviderMigrationCancelResult = {
  providerId: string
  cancelledBotIds: string[]
}

export type MemoryProviderGlobalTakeoverBotReadiness = {
  botId: string
  botName: string
  providerId: string | null
  providerName: string | null
  ready: boolean
  blockers: string[]
  migration: 'none' | 'previewed' | 'completed' | 'failed' | 'cancelled'
}

export type MemoryProviderGlobalTakeoverStatus = {
  active: boolean
  activatedAt?: number
  canEnable: boolean
  blockers: string[]
  bots: MemoryProviderGlobalTakeoverBotReadiness[]
}

export type MemoryProviderPrBotProject = MemoryProviderPrBotAuthorization & {
  botName?: string
  projectName?: string
}

export type MemoryProviderListPrBotsResult = {
  projects: MemoryProviderPrBotProject[]
}

export type MemoryProviderGrantPrBotProjectResult = {
  created: boolean
  project: MemoryProviderPrBotProject
}

export type MemoryProviderRevokePrBotProjectResult = {
  revoked: boolean
  projectKey: string | null
}

export type MemoryProviderListProjectDocumentsResult = {
  supported: boolean
  documents: SharedKnowledgeDocument[]
  degradedReason?: string
}

export type MemoryProviderCreateProjectKbResult = {
  supported: boolean
  providerId: string
  projectKey: string
  kbId: string | null
  created: boolean
  degradedReason?: string
}

export type MemoryProviderGetProjectDocumentResult = {
  supported: boolean
  document: SharedKnowledgeDocument | null
  degradedReason?: string
}

export type MemoryProviderCreateProjectDocumentResult = {
  supported: boolean
  document: SharedKnowledgeDocument | null
  degradedReason?: string
}

export type MemoryProviderUpdateProjectDocumentResult = {
  supported: boolean
  document: SharedKnowledgeDocument | null
  degradedReason?: string
}

export type MemoryProviderDeleteProjectDocumentResult = {
  supported: boolean
  deleted: boolean
  degradedReason?: string
}

export type MemoryProviderDeleteProjectKbResult = {
  supported: boolean
  deleted: boolean
  degradedReason?: string
}

export type MemoryProviderBindProjectKbResult = {
  supported: boolean
  bound: boolean
  providerId: string
  projectKey: string
  botId: string
  degradedReason?: string
}

export type MemoryProviderUnbindProjectKbResult = {
  supported: boolean
  unlinked: boolean
  providerId: string
  projectKey: string
  botId: string
  degradedReason?: string
}
