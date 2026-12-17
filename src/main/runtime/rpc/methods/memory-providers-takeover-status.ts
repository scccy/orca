import type {
  MemoryProviderGlobalTakeoverBotReadiness,
  MemoryProviderGlobalTakeoverStatus
} from '../../../../shared/memory-providers/memory-provider-rpc-types'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import type { RpcContext } from '../core'
import {
  computeTargetFingerprint,
  hasActiveSessionMcpPath,
  isBotAuthorizedForProvider
} from './memory-providers-migration-preview-state'

export async function computeGlobalTakeoverStatus(
  context: RpcContext,
  service: MemoryProviderService
): Promise<MemoryProviderGlobalTakeoverStatus> {
  const takeover = await service.configStore.getTakeover()
  const allBots = context.runtime.bots.list()
  const globalBlockers: string[] = []
  if (allBots.length === 0) {
    globalBlockers.push('no_bots')
  }
  const botStatuses: MemoryProviderGlobalTakeoverBotReadiness[] = []
  for (const bot of allBots) {
    const blockers: string[] = []
    const providerId = bot.externalMemory?.providerId ?? null
    let providerName: string | null = null
    const authorized = providerId !== null && isBotAuthorizedForProvider(bot, providerId)
    if (!authorized) {
      blockers.push('not_authorized')
    }
    const providerEntry = providerId ? service.registry.getEntry(providerId) : null
    if (providerId) {
      if (!providerEntry) {
        blockers.push('provider_not_installed')
      } else {
        const entry = providerEntry
        providerName = entry.provider.descriptor.name
        const providerEnabled = await service.registry.isEnabled(providerId)
        if (!providerEnabled) {
          blockers.push('provider_disabled')
        }
        const descriptor = entry.provider.descriptor
        if (typeof entry.provider.recall !== 'function') {
          blockers.push('missing_recall')
        }
        if (typeof entry.provider.write !== 'function') {
          blockers.push('missing_write')
        }
        if (
          typeof entry.provider.getSessionMcpConfig !== 'function' ||
          (authorized &&
            providerEnabled &&
            !(await hasActiveSessionMcpPath(service, entry, providerId, bot)))
        ) {
          blockers.push('missing_session_mcp')
        }
        const adminConfig = await service.configStore.getAdminConfig(providerId)
        const adminSecretConfigured = await service.credentialStore.getAdminSecretConfigured(
          providerId,
          descriptor.adminConfigSchema.filter((field) => field.secret).map((field) => field.key)
        )
        for (const field of descriptor.adminConfigSchema) {
          if (!field.required) {
            continue
          }
          if (field.secret) {
            if (!adminSecretConfigured[field.key]) {
              blockers.push(`missing_admin_secret:${field.key}`)
            }
          } else {
            const value = adminConfig[field.key]
            if (value === undefined || value === '') {
              blockers.push(`missing_admin_config:${field.key}`)
            }
          }
        }
        const botConfig = bot.externalMemory?.botConfig ?? {}
        const botSecretConfigured = await service.credentialStore.getBotSecretConfigured(
          bot.id,
          providerId,
          descriptor.botConfigSchema.filter((field) => field.secret).map((field) => field.key)
        )
        for (const field of descriptor.botConfigSchema) {
          if (!field.required) {
            continue
          }
          if (field.secret) {
            if (!botSecretConfigured[field.key]) {
              blockers.push(`missing_bot_secret:${field.key}`)
            }
          } else {
            const value = botConfig[field.key]
            if (value === undefined || value === '') {
              blockers.push(`missing_bot_config:${field.key}`)
            }
          }
        }
      }
    }
    let migrationStatus: MemoryProviderGlobalTakeoverBotReadiness['migration'] = 'none'
    if (providerId) {
      const migration = await service.configStore.getMigration(providerId, bot.id)
      if (migration) {
        migrationStatus = migration.status
        let completedUnverified = false
        if (migration.status === 'completed') {
          if (migration.recallVerified !== true || !providerEntry) {
            completedUnverified = true
          } else {
            const currentTargetFingerprint = await computeTargetFingerprint(
              service,
              providerEntry,
              providerId,
              bot
            )
            completedUnverified = migration.targetFingerprint !== currentTargetFingerprint
          }
        }
        const previewIncomplete =
          migration.status === 'previewed' &&
          (migration.confirmed === true || migration.claimToken !== undefined)
        if (migration.status === 'failed' || previewIncomplete || completedUnverified) {
          blockers.push('migration_incomplete')
        }
      }
    }
    botStatuses.push({
      botId: bot.id,
      botName: bot.name,
      providerId,
      providerName,
      ready: blockers.length === 0,
      blockers,
      migration: migrationStatus
    })
  }
  const canEnable = allBots.length > 0 && botStatuses.every((bot) => bot.ready)
  return {
    active: takeover.active,
    ...(takeover.activatedAt !== undefined ? { activatedAt: takeover.activatedAt } : {}),
    canEnable,
    blockers: globalBlockers,
    bots: botStatuses
  }
}
