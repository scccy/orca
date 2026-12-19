import { makeKb } from './memory-v2-test-fixtures'
import type { V2FakeState } from './memory-v2-test-server'

export const NOT_HANDLED = Symbol('v2-not-handled')

function providerState(
  state: V2FakeState,
  providerId: string
): {
  missing?: string
  disabled?: boolean
} {
  const provider = state.providers.find((entry) => entry.descriptor.id === providerId)
  if (!provider) {
    return { missing: `Memory provider "${providerId}" is not installed` }
  }
  return { disabled: !provider.enabled }
}

function projectKbFor(
  state: V2FakeState,
  params: Record<string, unknown>,
  providerId: string
): { projectKey: string; kbId: string } {
  const projectKey = String(params.projectKey ?? '')
  const kb = state.projectKbs.find((entry) => entry.projectKey === projectKey)
  if (!kb) {
    throw new Error(
      `Project "${projectKey}" has no knowledge base in memory provider "${providerId}"`
    )
  }
  if (typeof params.kbId === 'string' && params.kbId !== kb.kbId) {
    throw new Error(`Knowledge base "${params.kbId}" does not belong to project "${projectKey}"`)
  }
  return { projectKey, kbId: kb.kbId }
}

export function runBankMethod(
  state: V2FakeState,
  method: string,
  params: Record<string, unknown>
): unknown {
  if (method === 'memoryProviders.bindProjectKb') {
    const providerId = String(params.providerId)
    const targetBotId = String(params.botId ?? '')
    const expectedBankId =
      typeof params.expectedBankId === 'string' ? params.expectedBankId : undefined
    if (!expectedBankId) {
      throw new Error('expectedBankId is required to manage project knowledge base links')
    }
    const provider = providerState(state, providerId)
    if (provider.missing) {
      throw new Error(provider.missing)
    }
    const projectKey = String(params.projectKey ?? '')
    if (provider.disabled) {
      return {
        supported: false,
        bound: false,
        providerId,
        projectKey,
        botId: targetBotId,
        degradedReason: 'provider_disabled'
      }
    }
    if (params.permission && params.permission !== 'ro') {
      throw new Error('Project knowledge bases can only be linked read-only')
    }
    const currentBankId = state.botBankIds?.[targetBotId]
    if (currentBankId !== undefined && currentBankId !== expectedBankId) {
      throw new Error(`Bot "${targetBotId}" memory bank changed during the operation`)
    }
    projectKbFor(state, params, providerId)
    const kb = state.projectKbs.find((entry) => entry.projectKey === projectKey)!
    const linkedIds = [targetBotId, ...sameBankPeers(state, targetBotId, currentBankId)]
    const added = linkedIds.filter((id) => !kb.linkedBotIds.includes(id))
    if (!state.noopBind && added.length > 0) {
      state.projectKbs = state.projectKbs.map((entry) =>
        entry.projectKey === projectKey
          ? { ...entry, linkedBotIds: [...entry.linkedBotIds, ...added] }
          : entry
      )
    }
    return { supported: true, bound: true, providerId, projectKey, botId: targetBotId }
  }
  if (method === 'memoryProviders.unbindProjectKb') {
    const providerId = String(params.providerId)
    const targetBotId = String(params.botId ?? '')
    const expectedBankId =
      typeof params.expectedBankId === 'string' ? params.expectedBankId : undefined
    if (!expectedBankId) {
      throw new Error('expectedBankId is required to manage project knowledge base links')
    }
    const provider = providerState(state, providerId)
    if (provider.missing) {
      throw new Error(provider.missing)
    }
    const projectKey = String(params.projectKey ?? '')
    if (provider.disabled) {
      return {
        supported: false,
        unlinked: false,
        providerId,
        projectKey,
        botId: targetBotId,
        degradedReason: 'provider_disabled'
      }
    }
    const currentBankId = state.botBankIds?.[targetBotId]
    if (currentBankId !== undefined && currentBankId !== expectedBankId) {
      throw new Error(`Bot "${targetBotId}" memory bank changed during the operation`)
    }
    projectKbFor(state, params, providerId)
    state.projectKbs = state.projectKbs.map((entry) =>
      entry.projectKey === projectKey
        ? {
            ...entry,
            linkedBotIds: state.noopUnbind
              ? entry.linkedBotIds
              : entry.linkedBotIds.filter(
                  (id) =>
                    id !== targetBotId &&
                    !sameBankPeers(state, targetBotId, currentBankId).includes(id)
                )
          }
        : entry
    )
    return { supported: true, unlinked: true, providerId, projectKey, botId: targetBotId }
  }
  if (method === 'memoryProviders.syncProjectKb') {
    return runSyncProjectKb(state, params)
  }
  return NOT_HANDLED
}

function sameBankPeers(
  state: V2FakeState,
  targetBotId: string,
  bankId: string | undefined
): string[] {
  if (bankId === undefined || !state.botBankIds) {
    return []
  }
  return Object.entries(state.botBankIds)
    .filter(([botId, bank]) => botId !== targetBotId && bank === bankId)
    .map(([botId]) => botId)
}

function runSyncProjectKb(state: V2FakeState, params: Record<string, unknown>): unknown {
  const directory = typeof params.directory === 'string' ? params.directory : undefined
  const explicitKey =
    typeof params.projectKey === 'string' && params.projectKey.length > 0
      ? params.projectKey
      : undefined
  if (!directory && !explicitKey) {
    throw new Error('projectKey or directory is required to sync project KB')
  }
  const identityKey = directory ? (state.directoryKeys?.[directory] ?? directory) : undefined
  if (directory && explicitKey && explicitKey !== identityKey) {
    throw new Error(`Directory does not belong to project "${explicitKey}"`)
  }
  const projectKey = explicitKey ?? identityKey ?? ''
  const existing = state.projectKbs.find((kb) => kb.projectKey === projectKey)
  const ingestedCount = directory && !existing?.lastSyncedAt ? 1 : 0
  const syncedAt = directory ? new Date().toISOString() : undefined
  if (existing) {
    if (syncedAt) {
      state.projectKbs = state.projectKbs.map((kb) =>
        kb.projectKey === projectKey ? { ...kb, lastSyncedAt: syncedAt } : kb
      )
    }
    return {
      providerId: String(params.providerId),
      projectKey,
      created: false,
      kbId: existing.kbId,
      ingestedCount,
      linked: false
    }
  }
  const created = makeKb({
    projectKey,
    kbId: `kb:proj:${projectKey}`,
    name: typeof params.projectName === 'string' ? params.projectName : projectKey,
    linkedBotIds: []
  })
  state.projectKbs.push(syncedAt ? { ...created, lastSyncedAt: syncedAt } : created)
  return {
    providerId: String(params.providerId),
    projectKey,
    created: true,
    kbId: created.kbId,
    ingestedCount,
    linked: false
  }
}
