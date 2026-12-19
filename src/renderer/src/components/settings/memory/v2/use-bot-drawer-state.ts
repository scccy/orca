import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { fetchProviderFieldOptions } from '../bot-memory-config-actions'
import { fetchFieldOptionsSafely } from '../MemoryDynamicOptionsField'
import type {
  MemoryProviderConfigFieldOption,
  MemoryProviderPrBotProject,
  PublicMemoryProviderInfo,
  SharedKnowledgeProjectKbInfo
} from '../../../../../../shared/memory-providers'
import type { Bot } from '../../../../../../shared/bot-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  botUsageMode,
  effectiveBankId,
  externalMemoryOn,
  nativeMemoryOn,
  uniquePerBotField
} from './memory-v2-helpers'
import {
  configuredSecretMap,
  initialConfig,
  initialDraftSnapshot,
  isDraftDirty,
  partitionSchema,
  schemaForProvider,
  type DraftConfig
} from './bot-drawer-model'
import type { DrawerTab } from './bot-drawer-model'

export type BotMemoryDrawerArgs = {
  open: boolean
  target: RuntimeClientTarget
  bot: Bot
  providers: readonly PublicMemoryProviderInfo[]
  enabledProviders: readonly PublicMemoryProviderInfo[]
  activeProvider: PublicMemoryProviderInfo | undefined
  hostBots: readonly Bot[]
  prBots: readonly MemoryProviderPrBotProject[]
  projectKbs: readonly SharedKnowledgeProjectKbInfo[]
  botSecretConfigured: Readonly<Record<string, boolean>> | undefined
  takeoverActive: boolean
  onClose: () => void
  onSaved: () => Promise<void>
}

export function useBotDrawerState(args: BotMemoryDrawerArgs) {
  const {
    open,
    target,
    bot,
    providers,
    enabledProviders,
    activeProvider,
    hostBots,
    projectKbs,
    botSecretConfigured
  } = args
  const t = useTranslate()
  const initialSnapshot = useMemo(
    () => initialDraftSnapshot(bot, providers, activeProvider, enabledProviders),
    [bot, providers, activeProvider, enabledProviders]
  )
  const [tab, setTab] = useState<DrawerTab>('settings')
  const [nativeOn, setNativeOn] = useState(() => nativeMemoryOn(bot))
  const [externalOn, setExternalOn] = useState(() => externalMemoryOn(bot))
  const [providerId, setProviderId] = useState(initialSnapshot.providerId)
  const [autoInjectMode, setAutoInjectMode] = useState<string>(initialSnapshot.autoInjectMode)
  const [lastNonManualMode, setLastNonManualMode] = useState<string>(
    initialSnapshot.autoInjectMode !== 'manual' ? initialSnapshot.autoInjectMode : 'auto'
  )
  const provider = useMemo(
    () => providers.find((entry) => entry.descriptor.id === providerId),
    [providerId, providers]
  )
  const schema = provider?.descriptor.botConfigSchema ?? []
  const sameProviderAsSaved = bot.externalMemory?.providerId === providerId
  const [config, setConfig] = useState<DraftConfig>(() => initialSnapshot.config)
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({})
  const [clearedSecrets, setClearedSecrets] = useState<Record<string, boolean>>({})
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({})
  const [revokePending, setRevokePending] = useState(false)
  const [dynamicOptions, setDynamicOptions] = useState<
    Record<string, MemoryProviderConfigFieldOption[]>
  >({})
  const [loadingOptions, setLoadingOptions] = useState(false)
  const [saving, setSaving] = useState(false)
  const [provisioning, setProvisioning] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [bankSwitchOpen, setBankSwitchOpen] = useState(false)
  const [rotateConfirmOpen, setRotateConfirmOpen] = useState(false)
  const [revokeConfirmOpen, setRevokeConfirmOpen] = useState(false)
  const initialRef = useRef({
    nativeOn: initialSnapshot.nativeOn,
    externalOn: initialSnapshot.externalOn,
    providerId: initialSnapshot.providerId,
    autoInjectMode: initialSnapshot.autoInjectMode,
    config: initialSnapshot.config
  })

  const { secretFields, uniqueFields, otherFields } = useMemo(
    () => partitionSchema(provider?.descriptor.botConfigSchema ?? []),
    [provider]
  )
  const dynamicFieldKeys = useMemo(
    () =>
      [...uniqueFields, ...otherFields]
        .filter((field) => field.dynamicOptions === true)
        .map((field) => field.key),
    [otherFields, uniqueFields]
  )

  useEffect(() => {
    if (!open || !provider || dynamicFieldKeys.length === 0) {
      return
    }
    let canceled = false
    setLoadingOptions(true)
    void (async () => {
      try {
        const results = await Promise.all(
          dynamicFieldKeys.map(
            async (key) =>
              [
                key,
                await fetchFieldOptionsSafely(
                  (fieldKey) =>
                    fetchProviderFieldOptions(target, provider.descriptor.id, fieldKey, bot.id),
                  key
                )
              ] as const
          )
        )
        if (!canceled) {
          setDynamicOptions(Object.fromEntries(results))
        }
      } finally {
        if (!canceled) {
          setLoadingOptions(false)
        }
      }
    })()
    return () => {
      canceled = true
    }
  }, [bot.id, dynamicFieldKeys, open, provider, target])

  const configuredSecrets = useMemo(
    () => configuredSecretMap(secretFields, botSecretConfigured, clearedSecrets),
    [botSecretConfigured, clearedSecrets, secretFields]
  )
  const hasAnyConfiguredSecret = secretFields.some((field) => configuredSecrets[field.key])
  const hasAllConfiguredSecret = secretFields.every(
    (field) => configuredSecrets[field.key] || Boolean(secretDrafts[field.key])
  )
  const providerSupportsProvisioning = Boolean(
    provider?.descriptor.capabilities.autoProvisionBotKey
  )
  const currentBankId = effectiveBankId(bot, schema)
  const initUniqueField = uniquePerBotField(schema)
  const initialBankRaw = initUniqueField
    ? initialRef.current.config[initUniqueField.key]
    : undefined
  const initialBankId =
    typeof initialBankRaw === 'string' && initialBankRaw.trim().length > 0
      ? initialBankRaw.trim()
      : `orca::bot::${bot.id}`
  const linkedProjectKeys = bot.externalMemory?.linkedProjectKeys ?? []
  const linkedProjects = useMemo(
    () => projectKbs.filter((kb) => kb.linkedBotIds.includes(bot.id)),
    [bot.id, projectKbs]
  )
  const managedProject = args.prBots.find((entry) => entry.botId === bot.id)
  const managedProjectName =
    managedProject &&
    (projectKbs.find((kb) => kb.projectKey === managedProject.projectKey)?.name ??
      managedProject.projectName ??
      managedProject.projectKey)
  const configDirty = useMemo(
    () =>
      isDraftDirty({
        nativeOn,
        externalOn,
        providerId,
        autoInjectMode,
        revokePending,
        secretDrafts,
        clearedSecrets,
        config,
        initial: {
          nativeOn: initialRef.current.nativeOn,
          externalOn: initialRef.current.externalOn,
          providerId: initialRef.current.providerId,
          autoInjectMode: initialRef.current.autoInjectMode,
          config: initialRef.current.config
        }
      }),
    [
      autoInjectMode,
      clearedSecrets,
      config,
      externalOn,
      nativeOn,
      providerId,
      revokePending,
      secretDrafts
    ]
  )

  return {
    ...args,
    t,
    initialRef,
    tab,
    setTab,
    nativeOn,
    setNativeOn,
    externalOn,
    setExternalOn,
    providerId,
    setProviderId,
    autoInjectMode,
    setAutoInjectMode,
    lastNonManualMode,
    setLastNonManualMode,
    provider,
    schema,
    sameProviderAsSaved,
    config,
    setConfig,
    secretDrafts,
    setSecretDrafts,
    clearedSecrets,
    setClearedSecrets,
    revealedSecrets,
    setRevealedSecrets,
    revokePending,
    setRevokePending,
    dynamicOptions,
    setDynamicOptions,
    loadingOptions,
    saving,
    setSaving,
    provisioning,
    setProvisioning,
    saveError,
    setSaveError,
    discardOpen,
    setDiscardOpen,
    bankSwitchOpen,
    setBankSwitchOpen,
    rotateConfirmOpen,
    setRotateConfirmOpen,
    revokeConfirmOpen,
    setRevokeConfirmOpen,
    secretFields,
    uniqueFields,
    otherFields,
    configuredSecrets,
    hasAnyConfiguredSecret,
    hasAllConfiguredSecret,
    providerSupportsProvisioning,
    currentBankId,
    initialBankId,
    linkedProjectKeys,
    linkedProjects,
    managedProject,
    managedProjectName,
    configDirty,
    hostBots,
    projectKbs,
    schemaForProvider: (id: string) => schemaForProvider(providers, id),
    initialConfig: (id: string) => initialConfig(bot, id, schemaForProvider(providers, id)),
    botUsageMode: botUsageMode(bot, args.takeoverActive)
  }
}

export type BotDrawerState = ReturnType<typeof useBotDrawerState>
