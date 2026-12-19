import { resolveBotFieldWarning } from '../bot-memory-config-actions'
import type {
  MemoryAutoInjectMode,
  MemoryProviderConfigField,
  MemoryProviderConfigValue,
  PublicMemoryProviderInfo
} from '../../../../../../shared/memory-providers'
import type { Bot } from '../../../../../../shared/bot-types'
import { externalMemoryOn, nativeMemoryOn } from './memory-v2-helpers'

export type DrawerTab = 'settings' | 'credentials' | 'scopes'
export type DraftConfig = Record<string, MemoryProviderConfigValue>
export type Translate = (key: string, fallback: string, options?: Record<string, unknown>) => string

export function initialConfig(
  bot: Bot,
  providerId: string,
  schema: readonly MemoryProviderConfigField[]
): DraftConfig {
  const values: DraftConfig = {}
  const sameProvider = bot.externalMemory?.providerId === providerId
  const saved = sameProvider ? (bot.externalMemory?.botConfig ?? {}) : {}
  for (const field of schema) {
    if (field.secret) {
      continue
    }
    const raw = saved[field.key]
    if (raw !== undefined) {
      values[field.key] = raw
    } else if (field.defaultValue !== undefined) {
      values[field.key] = field.defaultValue
    } else if (field.type === 'boolean') {
      values[field.key] = false
    } else {
      values[field.key] = ''
    }
  }
  return values
}

export function resolveInitialProviderId(
  bot: Bot,
  activeProvider: PublicMemoryProviderInfo | undefined,
  enabledProviders: readonly PublicMemoryProviderInfo[]
): string {
  return (
    bot.externalMemory?.providerId ??
    activeProvider?.descriptor.id ??
    enabledProviders[0]?.descriptor.id ??
    ''
  )
}

export function schemaForProvider(
  providers: readonly PublicMemoryProviderInfo[],
  providerId: string
): readonly MemoryProviderConfigField[] {
  return (
    providers.find((entry) => entry.descriptor.id === providerId)?.descriptor.botConfigSchema ?? []
  )
}

export function initialDraftSnapshot(
  bot: Bot,
  providers: readonly PublicMemoryProviderInfo[],
  activeProvider: PublicMemoryProviderInfo | undefined,
  enabledProviders: readonly PublicMemoryProviderInfo[]
): {
  providerId: string
  autoInjectMode: string
  config: DraftConfig
  nativeOn: boolean
  externalOn: boolean
} {
  const providerId = resolveInitialProviderId(bot, activeProvider, enabledProviders)
  return {
    providerId,
    autoInjectMode: (bot.externalMemory?.autoInjectMode ?? 'auto') as string,
    config: initialConfig(bot, providerId, schemaForProvider(providers, providerId)),
    nativeOn: nativeMemoryOn(bot),
    externalOn: externalMemoryOn(bot)
  }
}

export function partitionSchema(schema: readonly MemoryProviderConfigField[]): {
  secretFields: MemoryProviderConfigField[]
  uniqueFields: MemoryProviderConfigField[]
  otherFields: MemoryProviderConfigField[]
} {
  const secretFields: MemoryProviderConfigField[] = []
  const uniqueFields: MemoryProviderConfigField[] = []
  const otherFields: MemoryProviderConfigField[] = []
  for (const field of schema) {
    if (field.secret) {
      secretFields.push(field)
    } else if (field.uniquePerBot === true) {
      uniqueFields.push(field)
    } else {
      otherFields.push(field)
    }
  }
  return { secretFields, uniqueFields, otherFields }
}

export function configuredSecretMap(
  secretFields: readonly MemoryProviderConfigField[],
  botSecretConfigured: Readonly<Record<string, boolean>> | undefined,
  clearedSecrets: Readonly<Record<string, boolean>>
): Record<string, boolean> {
  const map: Record<string, boolean> = {}
  for (const field of secretFields) {
    map[field.key] = Boolean(botSecretConfigured?.[field.key]) && !clearedSecrets[field.key]
  }
  return map
}

export function isDraftDirty(input: {
  nativeOn: boolean
  externalOn: boolean
  providerId: string
  autoInjectMode: string
  revokePending: boolean
  secretDrafts: Readonly<Record<string, string>>
  clearedSecrets: Readonly<Record<string, boolean>>
  config: DraftConfig
  initial: {
    nativeOn: boolean
    externalOn: boolean
    providerId: string
    autoInjectMode: string
    config: DraftConfig
  }
}): boolean {
  const { initial } = input
  if (input.nativeOn !== initial.nativeOn) {
    return true
  }
  if (input.externalOn !== initial.externalOn) {
    return true
  }
  if (input.providerId !== initial.providerId) {
    return true
  }
  if (input.autoInjectMode !== initial.autoInjectMode) {
    return true
  }
  if (input.revokePending) {
    return true
  }
  if (Object.values(input.secretDrafts).some((value) => value.length > 0)) {
    return true
  }
  if (Object.values(input.clearedSecrets).some(Boolean)) {
    return true
  }
  const keys = new Set([...Object.keys(input.config), ...Object.keys(initial.config)])
  for (const key of keys) {
    if ((input.config[key] ?? '') !== (initial.config[key] ?? '')) {
      return true
    }
  }
  return false
}

export function buildExternalMemoryPatch(input: {
  bot: Bot
  providerId: string
  sameProviderAsSaved: boolean
  autoInjectMode: string
  revokePending: boolean
  nextExternalOn: boolean
  cleanConfig: DraftConfig
}): NonNullable<Bot['externalMemory']> {
  const { bot, providerId, sameProviderAsSaved, autoInjectMode, revokePending, nextExternalOn } =
    input
  const sameProvider = sameProviderAsSaved && providerId === bot.externalMemory?.providerId
  return {
    on: revokePending ? false : nextExternalOn,
    providerId: providerId || null,
    autoInjectMode: autoInjectMode as MemoryAutoInjectMode,
    botConfig: input.cleanConfig as Record<string, string | boolean>,
    ...(sameProvider && bot.externalMemory?.linkedProjectKeys
      ? { linkedProjectKeys: bot.externalMemory.linkedProjectKeys }
      : {})
  }
}

export function buildSecretPayload(input: {
  secretFields: readonly MemoryProviderConfigField[]
  secretDrafts: Readonly<Record<string, string>>
  clearedSecrets: Readonly<Record<string, boolean>>
  revokePending: boolean
  botSecretConfigured: Readonly<Record<string, boolean>> | undefined
}): Record<string, string | null> {
  const secretsPayload: Record<string, string | null> = {}
  for (const field of input.secretFields) {
    const draft = input.secretDrafts[field.key]
    if (draft !== undefined && draft.length > 0) {
      secretsPayload[field.key] = draft
    } else if (
      (input.clearedSecrets[field.key] || input.revokePending) &&
      input.botSecretConfigured?.[field.key]
    ) {
      secretsPayload[field.key] = null
    }
  }
  return secretsPayload
}

export function buildStatusHint(input: {
  t: Translate
  takeoverActive: boolean
  externalOn: boolean
  hasAllConfiguredSecret: boolean
  provider: PublicMemoryProviderInfo | undefined
}): string {
  const { t, takeoverActive, externalOn, hasAllConfiguredSecret, provider } = input
  if (takeoverActive) {
    return t(
      'settings.memory.v2.drawerHintTakeover',
      'Global takeover is on. New sessions use only external memory; native memory is neither read nor written.'
    )
  }
  if (!externalOn) {
    return t(
      'settings.memory.v2.drawerHintOff',
      'External memory is off. When enabled, new sessions for this bot can use plugin memory.'
    )
  }
  if (hasAllConfiguredSecret && provider?.enabled) {
    return t(
      'settings.memory.v2.drawerHintReady',
      'External memory is ready. New Worker terminals load memory tools.'
    )
  }
  return t(
    'settings.memory.v2.drawerHintNeedsAuth',
    'External memory is not ready yet: finish plugin credentials or the bot-specific key.'
  )
}

export function buildBankWarning(input: {
  uniqueFields: readonly MemoryProviderConfigField[]
  schema: readonly MemoryProviderConfigField[]
  provider: PublicMemoryProviderInfo | undefined
  hostBots: readonly Bot[]
  botId: string
  config: DraftConfig
  t: Translate
}): string | undefined {
  const { uniqueFields, schema, provider, hostBots, botId, config, t } = input
  const first = uniqueFields[0]
  if (uniqueFields.length === 0 || !provider || !first) {
    return undefined
  }
  return resolveBotFieldWarning({
    schema,
    hostBots,
    currentBotId: botId,
    providerId: provider.descriptor.id,
    fieldKey: first.key,
    value: config[first.key] ?? '',
    t
  })
}
