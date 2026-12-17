import type { Bot } from '../../../../../shared/bot-types'
import {
  stripSecretConfigFields,
  type MemoryProviderConfigField,
  type MemoryProviderConfigFieldOption,
  type MemoryProviderConfigValue,
  type MemoryProviderDescriptor
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { Translate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import {
  listMemoryProviderFieldOptions,
  provisionBotMemoryKey,
  updateBotMemorySecrets
} from '@/runtime/memory-providers/memory-providers-client'

export async function fetchProviderFieldOptions(
  target: RuntimeClientTarget,
  providerId: string,
  fieldKey: string,
  botId: string
): Promise<MemoryProviderConfigFieldOption[]> {
  try {
    const result = await listMemoryProviderFieldOptions(target, { providerId, fieldKey, botId })
    return Array.isArray(result.options) ? result.options : []
  } catch {
    return []
  }
}

export function findConflictingBotNames(
  bots: readonly Bot[],
  currentBotId: string,
  providerId: string,
  fieldKey: string,
  value: MemoryProviderConfigValue
): string[] {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) {
    return []
  }
  const names: string[] = []
  for (const candidate of bots) {
    if (candidate.id === currentBotId || candidate.externalMemory?.providerId !== providerId) {
      continue
    }
    const existing = candidate.externalMemory?.botConfig?.[fieldKey]
    if (typeof existing === 'string' && existing.trim() === trimmed) {
      names.push(candidate.name || candidate.id)
    }
  }
  return names
}

export function resolveBotFieldWarning(params: {
  schema: readonly MemoryProviderConfigField[]
  hostBots: readonly Bot[]
  currentBotId: string
  providerId: string
  fieldKey: string
  value: MemoryProviderConfigValue
  t: Translate
}): string | undefined {
  const field = params.schema.find((candidate) => candidate.key === params.fieldKey)
  if (!field?.uniquePerBot) {
    return undefined
  }
  const conflicts = findConflictingBotNames(
    params.hostBots,
    params.currentBotId,
    params.providerId,
    params.fieldKey,
    params.value
  )
  if (conflicts.length === 0) {
    return undefined
  }
  return params.t(
    'settings.memory.duplicateScopeWarning',
    'Also bound to {{bots}}. Sharing one bank merges private memories; use a Linked Knowledge Bank for shared project knowledge.',
    { bots: conflicts.join(', ') }
  )
}

export function hasUniqueBotFieldChanged(
  schema: readonly MemoryProviderConfigField[],
  prevConfig: Readonly<Record<string, MemoryProviderConfigValue>> | undefined,
  nextConfig: Readonly<Record<string, MemoryProviderConfigValue>>
): boolean {
  return schema.some((field) => {
    if (!field.uniquePerBot) {
      return false
    }
    const prev =
      typeof prevConfig?.[field.key] === 'string' ? String(prevConfig[field.key]).trim() : ''
    const next =
      typeof nextConfig[field.key] === 'string' ? String(nextConfig[field.key]).trim() : ''
    return prev !== next
  })
}

export function normalizeOptionalEmptyFields(
  schema: readonly MemoryProviderConfigField[],
  config: Record<string, MemoryProviderConfigValue>
): Record<string, MemoryProviderConfigValue> {
  const normalized: Record<string, MemoryProviderConfigValue> = { ...config }
  for (const field of schema) {
    if (!field.required && normalized[field.key] === '') {
      delete normalized[field.key]
    }
  }
  return normalized
}

export async function saveBotMemoryConfigAndReprovision(params: {
  bot: Bot
  target: RuntimeClientTarget
  selectedProvider: {
    descriptor: Pick<MemoryProviderDescriptor, 'id' | 'botConfigSchema' | 'capabilities'>
  }
  config: Record<string, MemoryProviderConfigValue>
  secrets: Record<string, string | null>
  saveBotConfig: (cleanConfig: Record<string, MemoryProviderConfigValue>) => Promise<Bot | null>
  refreshProviders: () => Promise<void>
  t: Translate
}): Promise<{ reprovisioned: boolean; reprovisionError?: string }> {
  const schema = params.selectedProvider.descriptor.botConfigSchema
  const cleanConfig = normalizeOptionalEmptyFields(
    schema,
    stripSecretConfigFields(params.config, schema)
  )
  const uniqueFieldChanged = hasUniqueBotFieldChanged(
    schema,
    params.bot.externalMemory?.botConfig,
    cleanConfig
  )
  const saved = await params.saveBotConfig(cleanConfig)
  if (!saved) {
    throw new Error(
      params.t('settings.memory.botConfigSaveFailed', 'Could not save bot memory configuration.')
    )
  }
  if (Object.keys(params.secrets).length > 0) {
    await updateBotMemorySecrets(params.target, {
      botId: params.bot.id,
      providerId: params.selectedProvider.descriptor.id,
      secrets: params.secrets
    })
  }
  if (uniqueFieldChanged && params.selectedProvider.descriptor.capabilities.autoProvisionBotKey) {
    try {
      await provisionBotMemoryKey(params.target, {
        botId: params.bot.id,
        providerId: params.selectedProvider.descriptor.id,
        rotate: false
      })
      await Promise.all([params.refreshProviders(), refreshBotHost(params.bot.hostId)])
      return { reprovisioned: true }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      return {
        reprovisioned: false,
        reprovisionError: params.t(
          'settings.memory.reprovisionAfterConfigChangeFailed',
          'Configuration saved, but updating the bot key failed ({{reason}}). Click Auto-provision or Rotate bot key once the backend is reachable.',
          { reason }
        )
      }
    }
  }
  return { reprovisioned: false }
}
