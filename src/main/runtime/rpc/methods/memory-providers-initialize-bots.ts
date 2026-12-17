import type { z } from 'zod'
import type { MemoryProviderInitializeBotResult } from '../../../../shared/memory-providers/memory-provider-rpc-types'
import type { MemoryProvidersInitializeAuthorizedBotsParams } from '../../../../shared/rpc-contract/memory-providers-params'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import type { RpcContext } from '../core'
import { InvalidArgumentError } from '../core'
import { ownerOnly } from './bots-caller-gates'
import type { requireProviderEntry } from './memory-providers-admin'
import {
  classifyProvisionFailureMessage,
  provisionBotForProvider
} from './memory-providers-provisioning'

type ProviderEntry = ReturnType<typeof requireProviderEntry>

export async function initializeAuthorizedBots(
  context: RpcContext,
  params: z.infer<typeof MemoryProvidersInitializeAuthorizedBotsParams>,
  service: MemoryProviderService,
  entry: ProviderEntry
): Promise<{
  providerId: string
  supported: boolean
  capabilitiesDeclared: boolean
  results: MemoryProviderInitializeBotResult[]
  summary: { total: number; provisioned: number; alreadyInitialized: number; failed: number }
}> {
  ownerOnly(context, 'Only the host owner can initialize authorized bots for a memory provider')
  const capabilitiesDeclared = entry.capabilitiesDeclared
  const supported = Boolean(
    entry.provider.descriptor.capabilities.autoProvisionBotKey && entry.provider.provisionBotKey
  )
  if (!supported) {
    return {
      providerId: params.providerId,
      supported: false,
      capabilitiesDeclared,
      results: [],
      summary: { total: 0, provisioned: 0, alreadyInitialized: 0, failed: 0 }
    }
  }
  const allBots = context.runtime.bots.list()
  if (params.botIds && params.selectedBotIds) {
    throw new InvalidArgumentError('Provide either botIds or selectedBotIds, not both')
  }
  const allById = new Map(allBots.map((bot) => [bot.id, bot]))
  let targetBots: (typeof allBots)[number][]
  let explicitSelection = false
  if (params.selectedBotIds) {
    explicitSelection = true
    const selectedIds = [...new Set(params.selectedBotIds)]
    const missingIds = selectedIds.filter((id) => !allById.has(id))
    if (missingIds.length > 0) {
      throw new InvalidArgumentError(`Bots not found: ${missingIds.join(', ')}`)
    }
    const conflictingIds = selectedIds.filter((id) => {
      const ext = allById.get(id)!.externalMemory
      return Boolean(ext?.providerId && ext.providerId !== params.providerId)
    })
    if (conflictingIds.length > 0) {
      throw new InvalidArgumentError(
        `Bots are bound to another memory provider: ${conflictingIds.join(', ')}`
      )
    }
    targetBots = selectedIds.map((id) => allById.get(id)!)
  } else {
    const authorizedBots = allBots.filter(
      (bot) =>
        bot.externalMemory?.on === true && bot.externalMemory?.providerId === params.providerId
    )
    const authorizedById = new Map(authorizedBots.map((bot) => [bot.id, bot]))
    targetBots = authorizedBots
    if (params.botIds) {
      const requestedIds = [...new Set(params.botIds)]
      const unauthorizedIds = requestedIds.filter((id) => !authorizedById.has(id))
      if (unauthorizedIds.length > 0) {
        throw new InvalidArgumentError(
          `Bots are not authorized for memory provider "${params.providerId}": ${unauthorizedIds.join(', ')}`
        )
      }
      targetBots = requestedIds.map((id) => authorizedById.get(id)!)
    }
  }
  const results: MemoryProviderInitializeBotResult[] = []
  for (const bot of targetBots) {
    const previouslyAuthorized =
      bot.externalMemory?.on === true && bot.externalMemory.providerId === params.providerId
    const authorization: 'previously_authorized' | 'explicitly_selected' =
      explicitSelection && !previouslyAuthorized ? 'explicitly_selected' : 'previously_authorized'
    try {
      const outcome = await provisionBotForProvider({
        context,
        service,
        entry,
        providerId: params.providerId,
        bot,
        skipIfInitialized: !params.rotate,
        scope: 'authorized-bot-batch',
        callerAuth: { caller: 'host-owner' },
        allBots,
        bindAuthorized: authorization === 'explicitly_selected',
        selection: authorization
      })
      results.push({
        botId: bot.id,
        botName: bot.name,
        status: outcome.status,
        configuredKeys: outcome.configuredKeys,
        retryable: false,
        authorization
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      results.push({
        botId: bot.id,
        botName: bot.name,
        status: 'failed',
        failureKind: classifyProvisionFailureMessage(message),
        ...(message ? { message } : {}),
        retryable: true,
        authorization
      })
    }
  }
  return {
    providerId: params.providerId,
    supported: true,
    capabilitiesDeclared,
    results,
    summary: {
      total: results.length,
      provisioned: results.filter((result) => result.status === 'provisioned').length,
      alreadyInitialized: results.filter((result) => result.status === 'already_initialized')
        .length,
      failed: results.filter((result) => result.status === 'failed').length
    }
  }
}
