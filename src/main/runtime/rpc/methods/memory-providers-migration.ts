import { randomUUID } from 'node:crypto'
import type { MemoryProviderCapabilities } from '../../../../shared/memory-providers/memory-provider-schemas'
import type {
  MemoryProviderMigrationBotResult,
  MemoryProviderMigrationPreviewBot,
  MemoryProviderMigrationPreviewResult
} from '../../../../shared/memory-providers/memory-provider-rpc-types'
import {
  MemoryProvidersCancelMigrationParams,
  MemoryProvidersConfirmMigrationParams,
  MemoryProvidersPreviewMigrationParams
} from '../../../../shared/rpc-contract/memory-providers-params'
import {
  readNativeMemorySource,
  type NativeMemorySource
} from '../../../memory-providers/memory-migration-source'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { ownerOnly } from './bots-caller-gates'
import { requireProviderEntry } from './memory-providers-admin'
import {
  computeTargetFingerprint,
  isBotAuthorizedForProvider,
  emptyMigrationSource,
  migrationCapable,
  previewTokenHash,
  sourceSummary,
  PREVIEW_TTL_MS
} from './memory-providers-migration-preview-state'
import { migrateBotForProvider } from './memory-providers-migration-executor'

export const MEMORY_PROVIDER_MIGRATION_METHODS = [
  defineMethod({
    name: 'memoryProviders.previewMigration',
    ...notShared('host-admin'),
    params: MemoryProvidersPreviewMigrationParams,
    handler: async (params, context): Promise<MemoryProviderMigrationPreviewResult> => {
      ownerOnly(context, 'Only the host owner can preview native memory migration')
      const service = context.runtime.memoryProviders
      const entry = requireProviderEntry(service, params.providerId)
      const capabilitiesDeclared = entry.capabilitiesDeclared
      const supported = migrationCapable(entry)
      if (!supported) {
        return {
          providerId: params.providerId,
          supported: false,
          capabilitiesDeclared,
          source: 'native-memory',
          bots: []
        }
      }
      const allBots = context.runtime.bots.list()
      const allById = new Map(allBots.map((bot) => [bot.id, bot]))
      const requestedIds = [...new Set(params.botIds)]
      const missingIds = requestedIds.filter((id) => !allById.has(id))
      if (missingIds.length > 0) {
        throw new InvalidArgumentError(`Bots not found: ${missingIds.join(', ')}`)
      }
      const providerEnabled = await service.registry.isEnabled(params.providerId)
      const previews: MemoryProviderMigrationPreviewBot[] = []
      for (const botId of requestedIds) {
        const bot = allById.get(botId)!
        const authorized = isBotAuthorizedForProvider(bot, params.providerId)
        const blockers: string[] = []
        if (!authorized) {
          blockers.push('not_authorized')
        }
        if (!providerEnabled) {
          blockers.push('provider_disabled')
        }
        let source: NativeMemorySource = {
          ...emptyMigrationSource(),
          files: []
        }
        let sourceReadable = true
        if (authorized && providerEnabled) {
          try {
            if (!(await service.isBotFolderContained(bot))) {
              throw new Error('Native memory source escapes the bot home root')
            }
            source = await readNativeMemorySource(service.botFolder(bot))
          } catch {
            sourceReadable = false
            blockers.push('source_unreadable')
          }
          if (sourceReadable && source.totalFiles === 0) {
            blockers.push('no_source')
          }
        }
        const targetFingerprint = await computeTargetFingerprint(
          service,
          entry,
          params.providerId,
          bot
        )
        const existing = await service.configStore.getMigration(params.providerId, bot.id)
        const alreadyMigrated =
          blockers.length === 0 &&
          existing?.status === 'completed' &&
          existing.sourceDigest === source.digest &&
          existing.targetFingerprint === targetFingerprint
        if (alreadyMigrated) {
          previews.push({
            botId: bot.id,
            botName: bot.name,
            authorized,
            status: 'already_migrated',
            blockers: [],
            source: {
              ...sourceSummary(source),
              files: sourceSummary(source).files
            }
          })
          continue
        }
        if (blockers.length > 0) {
          if (existing?.status === 'previewed') {
            await service.configStore.setMigration(params.providerId, bot.id, {
              status: 'cancelled',
              updatedAt: Date.now()
            })
          }
          previews.push({
            botId: bot.id,
            botName: bot.name,
            authorized,
            status: 'blocked',
            blockers,
            source: sourceSummary(source)
          })
          continue
        }
        const token = randomUUID()
        const expiresAt = Date.now() + PREVIEW_TTL_MS
        const keepConfirmed = existing?.confirmed === true && existing.status !== 'completed'
        await service.configStore.setMigration(params.providerId, bot.id, {
          status: 'previewed',
          previewTokenHash: previewTokenHash(token),
          expiresAt,
          sourceDigest: source.digest,
          targetFingerprint,
          ...(keepConfirmed ? { confirmed: true } : {}),
          updatedAt: Date.now()
        })
        previews.push({
          botId: bot.id,
          botName: bot.name,
          authorized,
          status: 'ready',
          blockers: [],
          source: sourceSummary(source),
          previewToken: token,
          expiresAt
        })
      }
      return {
        providerId: params.providerId,
        supported: true,
        capabilitiesDeclared,
        source: 'native-memory',
        bots: previews
      }
    }
  }),
  defineMethod({
    name: 'memoryProviders.confirmMigration',
    ...notShared('host-admin'),
    params: MemoryProvidersConfirmMigrationParams,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can confirm native memory migration')
      const service = context.runtime.memoryProviders
      const entry = requireProviderEntry(service, params.providerId)
      if (!migrationCapable(entry)) {
        throw new InvalidArgumentError(
          `Memory provider "${params.providerId}" does not support native memory migration`
        )
      }
      const allBots = context.runtime.bots.list()
      const allById = new Map(allBots.map((bot) => [bot.id, bot]))
      const requestedIds = params.bots.map((item) => item.botId)
      if (new Set(requestedIds).size !== requestedIds.length) {
        throw new InvalidArgumentError('Duplicate botId in migration confirmation')
      }
      const missingIds = requestedIds.filter((id) => !allById.has(id))
      if (missingIds.length > 0) {
        throw new InvalidArgumentError(`Bots not found: ${missingIds.join(', ')}`)
      }
      const results: MemoryProviderMigrationBotResult[] = []
      for (const item of params.bots) {
        const bot = allById.get(item.botId)!
        const result = await migrateBotForProvider({
          service,
          entry,
          providerId: params.providerId,
          bot,
          previewToken: item.previewToken
        })
        results.push(result)
      }
      return {
        providerId: params.providerId,
        results,
        summary: {
          total: results.length,
          migrated: results.filter((result) => result.status === 'migrated').length,
          alreadyMigrated: results.filter((result) => result.status === 'already_migrated').length,
          failed: results.filter((result) => result.status === 'failed').length,
          skipped: results.filter((result) => result.status === 'skipped').length
        }
      }
    }
  }),
  defineMethod({
    name: 'memoryProviders.cancelMigration',
    ...notShared('host-admin'),
    params: MemoryProvidersCancelMigrationParams,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can cancel native memory migration')
      const service = context.runtime.memoryProviders
      const cancelledBotIds = await service.configStore.cancelMigrationPreviews(
        params.providerId,
        params.botIds
      )
      return { providerId: params.providerId, cancelledBotIds }
    }
  })
] as const

// Re-exported for tests that want to verify capability-less providers do not advertise migration.
export type { MemoryProviderCapabilities }
