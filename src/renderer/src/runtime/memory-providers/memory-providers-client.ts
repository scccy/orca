import type {
  MemoryAutoInjectMode,
  MemoryProviderConfigValue,
  MemoryProviderDelegation,
  MemoryProviderDescribeBotScopesResult,
  MemoryProviderDiagnoseResult,
  MemoryProviderGlobalTakeoverStatus,
  MemoryProviderGrantPrBotProjectResult,
  MemoryProviderInitializeAuthorizedBotsResult,
  MemoryProviderListFieldOptionsResult,
  MemoryProviderListPrBotsResult,
  MemoryProviderListProjectKbsResult,
  MemoryProviderMigrationCancelResult,
  MemoryProviderMigrationConfirmResult,
  MemoryProviderMigrationPreviewResult,
  MemoryProviderProvisionBotKeyRpcResult,
  MemoryProviderRevokePrBotProjectResult,
  MemoryProviderSyncProjectKbResult,
  MemoryProviderTestRecallResult,
  MemoryProviderUpdateBotSecretsResult,
  MemorySessionRole,
  PublicMemoryProviderInfo
} from '../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { call, emitMemoryProvidersChanged } from './memory-providers-client-core'
import { getRuntimeTargetHostId } from '../rpc/targets/runtime-client-target'

export {
  emitMemoryProvidersChanged,
  onMemoryProvidersChanged
} from './memory-providers-client-core'
export {
  bindMemoryProjectKb,
  createMemoryProjectDocument,
  deleteMemoryProjectDocument,
  deleteMemoryProjectKb,
  getMemoryProjectDocument,
  listMemoryProjectDocuments,
  unbindMemoryProjectKb,
  updateMemoryProjectDocument
} from './memory-providers-project-kb-client'

export async function listMemoryProviders(
  target: RuntimeClientTarget,
  botId?: string
): Promise<PublicMemoryProviderInfo[]> {
  const result = await call<{ providers: PublicMemoryProviderInfo[] }>(
    target,
    'list',
    botId ? { botId } : {}
  )
  return result.providers
}

export async function setMemoryProviderEnabled(
  target: RuntimeClientTarget,
  providerId: string,
  enabled: boolean
): Promise<PublicMemoryProviderInfo | null> {
  const result = await call<{ provider: PublicMemoryProviderInfo | null }>(target, 'setEnabled', {
    providerId,
    enabled
  })
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result.provider
}

export async function updateMemoryProviderAdminConfig(
  target: RuntimeClientTarget,
  input: {
    providerId: string
    adminConfig?: Record<string, MemoryProviderConfigValue>
    secrets?: Record<string, string | null>
  }
): Promise<PublicMemoryProviderInfo | null> {
  const result = await call<{ provider: PublicMemoryProviderInfo | null }>(
    target,
    'updateAdminConfig',
    input
  )
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result.provider
}

export function getMemoryProviderDelegation(
  target: RuntimeClientTarget
): Promise<MemoryProviderDelegation> {
  return call<MemoryProviderDelegation>(target, 'getDelegation')
}

export async function setMemoryProviderDelegation(
  target: RuntimeClientTarget,
  input: {
    delegateBotId: string | null
    allowedOperations?: string[]
  }
): Promise<MemoryProviderDelegation> {
  const result = await call<MemoryProviderDelegation>(target, 'setDelegation', input)
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}

export function diagnoseMemoryProvider(
  target: RuntimeClientTarget,
  input: { providerId: string; botId?: string }
): Promise<MemoryProviderDiagnoseResult> {
  return call<MemoryProviderDiagnoseResult>(target, 'diagnose', input)
}

export function describeBotMemoryScopes(
  target: RuntimeClientTarget,
  input: {
    botId: string
    providerId?: string
    projectKey?: string
    workspaceId?: string
    sessionRole?: MemorySessionRole
  }
): Promise<MemoryProviderDescribeBotScopesResult> {
  return call<MemoryProviderDescribeBotScopesResult>(target, 'describeBotScopes', input)
}

export async function provisionBotMemoryKey(
  target: RuntimeClientTarget,
  input: { botId: string; providerId?: string; rotate?: boolean }
): Promise<MemoryProviderProvisionBotKeyRpcResult> {
  const result = await call<MemoryProviderProvisionBotKeyRpcResult>(
    target,
    'provisionBotKey',
    input
  )
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}

export async function updateBotMemorySecrets(
  target: RuntimeClientTarget,
  input: { botId: string; providerId?: string; secrets: Record<string, string | null> }
): Promise<MemoryProviderUpdateBotSecretsResult> {
  const result = await call<MemoryProviderUpdateBotSecretsResult>(target, 'updateBotSecrets', input)
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}

export async function initializeAuthorizedMemoryBots(
  target: RuntimeClientTarget,
  input: { providerId: string; botIds?: string[]; selectedBotIds?: string[]; rotate?: boolean }
): Promise<MemoryProviderInitializeAuthorizedBotsResult> {
  const result = await call<MemoryProviderInitializeAuthorizedBotsResult>(
    target,
    'initializeAuthorizedBots',
    input
  )
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}

export function previewMemoryMigration(
  target: RuntimeClientTarget,
  input: { providerId: string; botIds: string[] }
): Promise<MemoryProviderMigrationPreviewResult> {
  return call<MemoryProviderMigrationPreviewResult>(target, 'previewMigration', input)
}

export async function confirmMemoryMigration(
  target: RuntimeClientTarget,
  input: { providerId: string; bots: { botId: string; previewToken: string }[] }
): Promise<MemoryProviderMigrationConfirmResult> {
  const result = await call<MemoryProviderMigrationConfirmResult>(target, 'confirmMigration', {
    providerId: input.providerId,
    confirm: true,
    bots: input.bots
  })
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}

export async function cancelMemoryMigration(
  target: RuntimeClientTarget,
  input: { providerId: string; botIds?: string[] }
): Promise<MemoryProviderMigrationCancelResult> {
  const result = await call<MemoryProviderMigrationCancelResult>(target, 'cancelMigration', input)
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}

export function getMemoryGlobalTakeover(
  target: RuntimeClientTarget
): Promise<MemoryProviderGlobalTakeoverStatus> {
  return call<MemoryProviderGlobalTakeoverStatus>(target, 'getGlobalTakeover')
}

export async function setMemoryGlobalTakeover(
  target: RuntimeClientTarget,
  input: { enabled: boolean }
): Promise<MemoryProviderGlobalTakeoverStatus> {
  const result = await call<MemoryProviderGlobalTakeoverStatus>(target, 'setGlobalTakeover', {
    enabled: input.enabled,
    confirm: true
  })
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}

export function listMemoryProviderFieldOptions(
  target: RuntimeClientTarget,
  input: { providerId: string; fieldKey: string; botId?: string }
): Promise<MemoryProviderListFieldOptionsResult> {
  return call<MemoryProviderListFieldOptionsResult>(target, 'listFieldOptions', input)
}

export function listMemoryProjectKbs(
  target: RuntimeClientTarget,
  input: { providerId: string; botId?: string; projectKey?: string }
): Promise<MemoryProviderListProjectKbsResult> {
  return call<MemoryProviderListProjectKbsResult>(target, 'listProjectKbs', input)
}

export async function syncMemoryProjectKb(
  target: RuntimeClientTarget,
  input: {
    providerId: string
    botId?: string
    projectKey?: string
    directory?: string
    projectName?: string
    forceReindex?: boolean
    linkBot?: boolean
  }
): Promise<MemoryProviderSyncProjectKbResult> {
  const result = await call<MemoryProviderSyncProjectKbResult>(target, 'syncProjectKb', input)
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}

export async function listMemoryPrBots(
  target: RuntimeClientTarget
): Promise<MemoryProviderListPrBotsResult> {
  return call<MemoryProviderListPrBotsResult>(target, 'listPrBots', {})
}

export async function grantMemoryPrBotProject(
  target: RuntimeClientTarget,
  input: { botId: string; projectKey: string }
): Promise<MemoryProviderGrantPrBotProjectResult> {
  const result = await call<MemoryProviderGrantPrBotProjectResult>(
    target,
    'grantPrBotProject',
    input
  )
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}

export async function revokeMemoryPrBotProject(
  target: RuntimeClientTarget,
  input: { botId: string; projectKey?: string }
): Promise<MemoryProviderRevokePrBotProjectResult> {
  const result = await call<MemoryProviderRevokePrBotProjectResult>(
    target,
    'revokePrBotProject',
    input
  )
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}

export function testBotMemoryRecall(
  target: RuntimeClientTarget,
  input: {
    botId: string
    query: string
    providerId?: string
    workspaceId?: string
    projectKey?: string
    mode?: MemoryAutoInjectMode
    limit?: number
  }
): Promise<MemoryProviderTestRecallResult> {
  return call<MemoryProviderTestRecallResult>(target, 'testRecall', input)
}
