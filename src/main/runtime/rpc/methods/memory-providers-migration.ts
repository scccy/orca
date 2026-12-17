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
  MemoryProvidersPreviewMigrationParams,
  MemoryProvidersSetGlobalTakeoverParams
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
  stableJson,
  PREVIEW_TTL_MS
} from './memory-providers-migration-preview-state'
import { migrateBotForProvider } from './memory-providers-migration-executor'
import { computeGlobalTakeoverStatus } from './memory-providers-takeover-status'

export const MEMORY_PROVIDER_MIGRATION_METHODS = [
  defineMethod({
    name: 'memoryProviders.previewMigration',
    ...notShared('host-admin'),
    params: MemoryProvidersPreviewMigrationParams,
    handler: async (params, context): Promise<MemoryProviderMigrationPreviewResult> => {
      ownerOnly(context, 'Only the host owner can preview native memory migration')
      const service = context.runtime.memoryProviders
      const entry = requireProviderEntry(service, params.providerId)
      const supported = migrationCapable(entry)
      if (!supported) {
        return {
          providerId: params.providerId,
          supported: false,
          capabilitiesDeclared: entry.capabilitiesDeclared,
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
        if (blockers.length > 0) {
          const blockedWrite = await service.configStore.saveMigrationPreview(
            params.providerId,
            bot.id,
            { kind: 'blocked' }
          )
          if (blockedWrite.status === 'claim_in_progress') {
            if (!blockers.includes('migration_in_progress')) {
              blockers.push('migration_in_progress')
            }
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
        const writeResult = await service.configStore.saveMigrationPreview(
          params.providerId,
          bot.id,
          {
            kind: 'ready',
            previewTokenHash: previewTokenHash(token),
            expiresAt,
            sourceDigest: source.digest,
            targetFingerprint
          }
        )
        if (writeResult.status === 'already_migrated') {
          previews.push({
            botId: bot.id,
            botName: bot.name,
            authorized,
            status: 'already_migrated',
            blockers: [],
            source: sourceSummary(source)
          })
          continue
        }
        if (writeResult.status !== 'saved') {
          previews.push({
            botId: bot.id,
            botName: bot.name,
            authorized,
            status: 'blocked',
            blockers:
              writeResult.status === 'claim_in_progress'
                ? ['migration_in_progress']
                : ['migration_state_conflict'],
            source: sourceSummary(source)
          })
          continue
        }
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
        capabilitiesDeclared: entry.capabilitiesDeclared,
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
        const result = await migrateBotForProvider({
          service,
          entry,
          providerId: params.providerId,
          botId: item.botId,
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
  }),
  defineMethod({
    name: 'memoryProviders.getGlobalTakeover',
    ...notShared('host-admin'),
    params: null,
    handler: async (_params, context) => {
      ownerOnly(context, 'Only the host owner can view global memory takeover status')
      return computeGlobalTakeoverStatus(context, context.runtime.memoryProviders)
    }
  }),
  defineMethod({
    name: 'memoryProviders.setGlobalTakeover',
    ...notShared('host-admin'),
    params: MemoryProvidersSetGlobalTakeoverParams,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can change global memory takeover')
      if (!params.confirm) {
        throw new InvalidArgumentError(
          'Explicit confirmation is required to change global memory takeover'
        )
      }
      const service = context.runtime.memoryProviders
      if (params.enabled) {
        const botSignature = stableJson(context.runtime.bots.list())
        const configSignature = stableJson(await service.configStore.getConfigSnapshot())
        const readiness = await computeGlobalTakeoverStatus(context, service)
        if (!readiness.canEnable || readiness.bots.some((bot) => !bot.ready)) {
          const details = readiness.bots
            .filter((bot) => !bot.ready)
            .map((bot) => `${bot.botName} (${bot.blockers.join(', ')})`)
            .join('; ')
          throw new InvalidArgumentError(
            `Global memory takeover requires every bot to be ready${details ? `: ${details}` : ''}`
          )
        }
        const current = await service.configStore.getTakeover()
        if (!current.active) {
          const write = await service.configStore.setTakeoverChecked({
            active: true,
            validate: (file) => {
              if (
                stableJson(context.runtime.bots.list()) !== botSignature ||
                stableJson(file) !== configSignature
              ) {
                return 'Global memory takeover requires every bot to be ready: bot list or migration state changed during check; retry'
              }
              return null
            }
          })
          if (!write.applied) {
            throw new InvalidArgumentError(
              write.error ?? 'Global memory takeover requires every bot to be ready'
            )
          }
        }
      } else {
        await service.configStore.setTakeover({ active: false })
      }
      return computeGlobalTakeoverStatus(context, service)
    }
  })
] as const

// Re-exported for tests that want to verify capability-less providers do not advertise migration.
export type { MemoryProviderCapabilities }
