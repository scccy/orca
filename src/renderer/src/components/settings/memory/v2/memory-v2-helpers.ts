import type { Bot } from '../../../../../../shared/bot-types'
import type {
  MemoryProviderConfigField,
  MemoryProviderPrBotProject,
  PublicMemoryProviderInfo,
  SharedKnowledgeProjectKbInfo
} from '../../../../../../shared/memory-providers'

export const DEFAULT_BOT_PAGE_SIZE = 5
export const BOT_PAGE_SIZES = [5, 10, 20] as const
export const BANK_PICKER_PAGE_SIZE = 4
export const PROJECT_KEY_PATTERN = /^[\p{L}\p{N}._/-]{1,72}$/u

export type BotMemoryStatus = 'ready' | 'needsAuth' | 'off' | 'pluginDisabled'

export function externalMemoryOn(bot: Bot): boolean {
  return bot.externalMemory?.on === true
}

export function nativeMemoryOn(bot: Bot): boolean {
  return bot.nativeMemory?.on !== false
}

export function botProviderId(bot: Bot): string | null {
  return bot.externalMemory?.providerId ?? null
}

export function uniquePerBotField(
  schema: readonly MemoryProviderConfigField[] | undefined
): MemoryProviderConfigField | undefined {
  return schema?.find((field) => field.uniquePerBot === true)
}

export function effectiveBankId(
  bot: Bot,
  schema: readonly MemoryProviderConfigField[] | undefined
): string {
  const field = uniquePerBotField(schema)
  const raw = field ? bot.externalMemory?.botConfig?.[field.key] : undefined
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim()
  }
  return `orca::bot::${bot.id}`
}

export function providerSecretConfigured(
  provider: PublicMemoryProviderInfo,
  botSecretConfigured: Readonly<Record<string, boolean>> | undefined
): boolean {
  const secretFields = provider.descriptor.botConfigSchema.filter((field) => field.secret)
  if (secretFields.length === 0) {
    return true
  }
  return secretFields.every((field) => botSecretConfigured?.[field.key] === true)
}

export function providerAdminConfigReady(provider: PublicMemoryProviderInfo): boolean {
  for (const field of provider.descriptor.adminConfigSchema) {
    const value = provider.adminConfig[field.key]
    if (field.required) {
      if (field.secret) {
        if (provider.adminSecretConfigured[field.key] !== true) {
          return false
        }
      } else if (value === undefined || value === '' || value === null) {
        return false
      }
    }
  }
  const requiredSecretFields = provider.descriptor.adminConfigSchema.filter(
    (field) => field.secret && field.required
  )
  return requiredSecretFields.every((field) => provider.adminSecretConfigured[field.key] === true)
}

export function providerPluginDisabled(provider: PublicMemoryProviderInfo | undefined): boolean {
  return !provider || !provider.enabled || provider.workerState === 'errored'
}

export function botReadiness(
  bot: Bot,
  provider: PublicMemoryProviderInfo | undefined,
  botSecretConfigured: Readonly<Record<string, boolean>> | undefined
): { status: BotMemoryStatus; ready: boolean } {
  if (!externalMemoryOn(bot) || !bot.externalMemory?.providerId) {
    return { status: 'off', ready: false }
  }
  const targetProvider =
    provider && provider.descriptor.id === bot.externalMemory.providerId ? provider : provider
  if (providerPluginDisabled(targetProvider)) {
    return { status: 'pluginDisabled', ready: false }
  }
  if (
    !targetProvider ||
    !providerSecretConfigured(targetProvider, botSecretConfigured) ||
    !providerAdminConfigReady(targetProvider)
  ) {
    return { status: 'needsAuth', ready: false }
  }
  return { status: 'ready', ready: true }
}

export function botUsageMode(
  bot: Bot,
  takeoverActive = false
): 'native' | 'both' | 'external' | 'off' {
  const native = !takeoverActive && nativeMemoryOn(bot)
  const external = externalMemoryOn(bot)
  if (native && external) {
    return 'both'
  }
  if (native) {
    return 'native'
  }
  if (external) {
    return 'external'
  }
  return 'off'
}

export function paginate<T>(
  items: readonly T[],
  page: number,
  pageSize: number
): { page: number; pages: number; items: T[]; start: number; end: number } {
  const pages = Math.max(1, Math.ceil(items.length / pageSize))
  const clampedPage = Math.min(Math.max(1, page), pages)
  const start = (clampedPage - 1) * pageSize
  const end = Math.min(items.length, start + pageSize)
  return { page: clampedPage, pages, items: items.slice(start, end), start, end }
}

export function activeProviderId(
  providers: readonly PublicMemoryProviderInfo[],
  selectedProviderId: string | null
): string | null {
  if (selectedProviderId && providers.some((p) => p.descriptor.id === selectedProviderId)) {
    return selectedProviderId
  }
  const enabled = providers.filter((p) => p.enabled)
  const shared = enabled.find((p) => p.descriptor.capabilities.sharedKnowledgeBase)
  return shared?.descriptor.id ?? enabled[0]?.descriptor.id ?? providers[0]?.descriptor.id ?? null
}

export type ProjectStatus = 'configured' | 'needsManagers' | 'needsBanks'

export function projectStatus(
  kb: SharedKnowledgeProjectKbInfo,
  managers: readonly MemoryProviderPrBotProject[]
): ProjectStatus {
  if (kb.linkedBotIds.length === 0) {
    return 'needsBanks'
  }
  if (!managers.some((entry) => entry.projectKey === kb.projectKey)) {
    return 'needsManagers'
  }
  return 'configured'
}

export function mergeProjectKbLinks(
  baseKbs: readonly SharedKnowledgeProjectKbInfo[],
  perBotKbs: readonly { botId: string; kbs: readonly SharedKnowledgeProjectKbInfo[] }[]
): SharedKnowledgeProjectKbInfo[] {
  const byKey = new Map<string, SharedKnowledgeProjectKbInfo>()
  for (const kb of baseKbs) {
    byKey.set(kb.projectKey, { ...kb, linkedBotIds: [...kb.linkedBotIds] })
  }
  for (const { botId, kbs } of perBotKbs) {
    for (const kb of kbs) {
      const existing = byKey.get(kb.projectKey)
      if (!existing) {
        byKey.set(kb.projectKey, {
          ...kb,
          linkedBotIds: [...new Set([...kb.linkedBotIds, botId])]
        })
        continue
      }
      const linked = new Set(existing.linkedBotIds)
      for (const id of kb.linkedBotIds) {
        linked.add(id)
      }
      linked.add(botId)
      byKey.set(kb.projectKey, { ...existing, linkedBotIds: [...linked] })
    }
  }
  return [...byKey.values()]
}

export function validateProjectNameAndKey(
  name: string,
  key: string,
  existingKbs: readonly SharedKnowledgeProjectKbInfo[]
): 'empty' | 'invalid' | 'duplicate' | null {
  const trimmedName = name.trim()
  if (trimmedName.length === 0) {
    return 'empty'
  }
  const trimmedKey = key.trim()
  const validName = PROJECT_KEY_PATTERN.test(trimmedName)
  const validKey = trimmedKey.length === 0 || PROJECT_KEY_PATTERN.test(trimmedKey)
  if (!validName || !validKey) {
    return 'invalid'
  }
  const duplicate = existingKbs.some(
    (kb) =>
      kb.name.trim().toLowerCase() === trimmedName.toLowerCase() ||
      (trimmedKey.length > 0 && kb.projectKey.toLowerCase() === trimmedKey.toLowerCase())
  )
  return duplicate ? 'duplicate' : null
}

export function bankOwnerSummary(names: readonly string[]): string {
  const shown = names.slice(0, 3).join('、')
  return names.length > 3 ? `${shown} 等` : shown
}
