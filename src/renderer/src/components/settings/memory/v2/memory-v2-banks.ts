import type { Bot } from '../../../../../../shared/bot-types'
import type { PublicMemoryProviderInfo } from '../../../../../../shared/memory-providers'
import { botProviderId, botReadiness, effectiveBankId, externalMemoryOn } from './memory-v2-helpers'

export type BankEntry = {
  key: string
  providerId: string | null
  bankId: string | null
  botIds: string[]
  botNames: string[]
  unavailableIds: string[]
  ready: boolean
  existing: boolean
  shared: boolean
  selectable: boolean
}

export type ProjectBankSummary = {
  entries: BankEntry[]
  linkedBankCount: number
  linkedBotIds: string[]
  ownerNames: string[]
  unavailableCount: number
}

export function buildBankEntries(
  bots: readonly Bot[],
  provider: PublicMemoryProviderInfo | undefined | null,
  linkedBotIds: readonly string[],
  readinessByBot: ReadonlyMap<string, boolean>
): BankEntry[] {
  const schema = provider?.descriptor.botConfigSchema
  const providerId = provider?.descriptor.id ?? null
  const linked = new Set(linkedBotIds)
  const botById = new Map(bots.map((bot) => [bot.id, bot]))
  const byKey = new Map<
    string,
    {
      providerId: string
      bankId: string
      botIds: string[]
      botNames: string[]
      unavailableIds: string[]
      ready: boolean
    }
  >()
  const addToBank = (
    pid: string,
    bankId: string,
    botId: string,
    botName: string,
    ready: boolean
  ): void => {
    const key = `${pid}\u0000${bankId}`
    const entry = byKey.get(key) ?? {
      providerId: pid,
      bankId,
      botIds: [],
      botNames: [],
      unavailableIds: [],
      ready: false
    }
    if (!entry.botIds.includes(botId)) {
      entry.botIds.push(botId)
      entry.botNames.push(botName)
      if (ready) {
        entry.ready = true
      } else {
        entry.unavailableIds.push(botId)
      }
    }
    byKey.set(key, entry)
  }
  if (providerId) {
    for (const bot of bots) {
      if (botProviderId(bot) !== providerId) {
        continue
      }
      const ready = externalMemoryOn(bot) && readinessByBot.get(bot.id) === true
      if (!externalMemoryOn(bot) && !linked.has(bot.id)) {
        continue
      }
      addToBank(providerId, effectiveBankId(bot, schema), bot.id, bot.name || bot.id, ready)
    }
  }
  const entries: BankEntry[] = []
  for (const item of byKey.values()) {
    const existing = item.botIds.some((botId) => linked.has(botId))
    if (!item.ready && !existing) {
      continue
    }
    entries.push({
      key: `${item.providerId}\u0000${item.bankId}`,
      providerId: item.providerId,
      bankId: item.bankId,
      botIds: item.botIds,
      botNames: item.botNames,
      unavailableIds: item.unavailableIds,
      ready: item.ready,
      existing,
      shared: item.botIds.length > 1,
      selectable: true
    })
  }
  for (const linkedId of linked) {
    const bot = botById.get(linkedId)
    const boundToProvider =
      bot !== undefined && providerId !== null && botProviderId(bot) === providerId
    if (boundToProvider) {
      continue
    }
    entries.push({
      key: `unresolved:${linkedId}`,
      providerId: null,
      bankId: null,
      botIds: [linkedId],
      botNames: [bot ? bot.name || bot.id : linkedId],
      unavailableIds: [linkedId],
      ready: false,
      existing: true,
      shared: false,
      selectable: false
    })
  }
  return entries
}

export function summarizeProjectBanks(entries: readonly BankEntry[]): ProjectBankSummary {
  const linkedEntries = entries.filter((entry) => entry.existing)
  const linkedBotIds: string[] = []
  const ownerNames: string[] = []
  for (const entry of linkedEntries) {
    for (const botId of entry.botIds) {
      if (!linkedBotIds.includes(botId)) {
        linkedBotIds.push(botId)
      }
    }
    for (const name of entry.botNames) {
      if (!ownerNames.includes(name)) {
        ownerNames.push(name)
      }
    }
  }
  return {
    entries: [...entries],
    linkedBankCount: linkedEntries.filter((entry) => entry.bankId !== null).length,
    linkedBotIds,
    ownerNames,
    unavailableCount: linkedEntries.filter((entry) => !entry.ready).length
  }
}

export function countProjectLinkedBanks(
  bots: readonly Bot[],
  provider: PublicMemoryProviderInfo | undefined | null,
  linkedBotIds: readonly string[]
): number {
  return summarizeProjectBanks(buildBankEntries(bots, provider, linkedBotIds, new Map()))
    .linkedBankCount
}

export function connectCandidateBots(
  bots: readonly Bot[],
  provider: PublicMemoryProviderInfo | undefined,
  botSecrets: Record<string, Record<string, boolean>>,
  providerId: string
): Bot[] {
  return bots.filter((bot) => {
    const bound = botProviderId(bot)
    if (bound && bound !== providerId) {
      return false
    }
    return !botReadiness(bot, provider, botSecrets[bot.id]).ready
  })
}
