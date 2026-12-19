import { toast } from 'sonner'
import { refreshBotHost } from '@/lib/bot-catalog'
import { updateBotReporting } from '@/components/bots/bot-update-reporting'
import {
  hasUniqueBotFieldChanged,
  normalizeOptionalEmptyFields,
  saveBotMemoryConfigAndReprovision
} from '../bot-memory-config-actions'
import { provisionBotMemoryKey } from '@/runtime/memory-providers/memory-providers-client'
import { stripSecretConfigFields } from '../../../../../../shared/memory-providers/memory-provider-config-sanitizer'
import { botProviderId } from './memory-v2-helpers'
import {
  buildBankWarning,
  buildExternalMemoryPatch,
  buildSecretPayload,
  buildStatusHint,
  initialConfig,
  type DraftConfig
} from './bot-drawer-model'
import { useBotDrawerState, type BotMemoryDrawerArgs } from './use-bot-drawer-state'

export type { BotMemoryDrawerArgs }
export type { DrawerTab, DraftConfig } from './bot-drawer-model'
export { initialConfig }

export function useBotMemoryDrawer(args: BotMemoryDrawerArgs) {
  const state = useBotDrawerState(args)
  const {
    t,
    target,
    bot,
    providers,
    enabledProviders,
    hostBots,
    botSecretConfigured,
    takeoverActive,
    onClose,
    onSaved,
    nativeOn,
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
    setRevealedSecrets,
    revokePending,
    setRevokePending,
    saving,
    setSaving,
    provisioning,
    setProvisioning,
    setSaveError,
    setDiscardOpen,
    setBankSwitchOpen,
    secretFields,
    uniqueFields,
    hasAllConfiguredSecret,
    configDirty,
    initialRef
  } = state

  const handleProviderChange = (nextId: string): void => {
    const nextProvider = providers.find((entry) => entry.descriptor.id === nextId)
    setProviderId(nextId)
    setConfig(initialConfig(bot, nextId, nextProvider?.descriptor.botConfigSchema ?? []))
    setSecretDrafts({})
    setClearedSecrets({})
    setRevealedSecrets({})
    setRevokePending(false)
  }

  const handleAutoInjectToggle = (next: boolean): void => {
    if (next) {
      setAutoInjectMode(lastNonManualMode === 'manual' ? 'auto' : lastNonManualMode)
    } else {
      if (autoInjectMode !== 'manual') {
        setLastNonManualMode(autoInjectMode)
      }
      setAutoInjectMode('manual')
    }
  }

  const requestClose = (): void => {
    if (saving || provisioning) {
      return
    }
    if (configDirty) {
      setDiscardOpen(true)
      return
    }
    onClose()
  }

  const performSave = async (
    overrides: { externalOn?: boolean; provisionAfter?: boolean } = {}
  ): Promise<void> => {
    if (!provider) {
      setSaveError(
        t('settings.memory.v2.noProviderError', 'Select an enabled memory plugin first.')
      )
      return
    }
    const nextExternalOn = overrides.externalOn ?? externalOn
    setSaving(true)
    setSaveError(null)
    try {
      const secretsPayload = buildSecretPayload({
        secretFields,
        secretDrafts,
        clearedSecrets,
        revokePending,
        botSecretConfigured
      })
      const result = await saveBotMemoryConfigAndReprovision({
        bot,
        target,
        selectedProvider: {
          descriptor: {
            id: provider.descriptor.id,
            botConfigSchema: provider.descriptor.botConfigSchema,
            capabilities: provider.descriptor.capabilities
          }
        },
        config,
        secrets: secretsPayload,
        saveBotConfig: async (cleanConfig) => {
          const updates: Parameters<typeof updateBotReporting>[1] = {
            externalMemory: buildExternalMemoryPatch({
              bot,
              providerId,
              sameProviderAsSaved,
              autoInjectMode,
              revokePending,
              nextExternalOn,
              cleanConfig: cleanConfig as DraftConfig
            }),
            nativeMemory: { on: nativeOn }
          }
          return updateBotReporting({ id: bot.id, hostId: bot.hostId }, updates)
        },
        refreshProviders: async () => {
          await refreshBotHost(bot.hostId)
        },
        t
      })
      if (!result.reprovisioned && result.reprovisionError) {
        setSaveError(result.reprovisionError)
        toast.error(result.reprovisionError)
        await onSaved()
        return
      }
      if (overrides.provisionAfter && provider.descriptor.capabilities.autoProvisionBotKey) {
        try {
          await provisionBotMemoryKey(target, {
            botId: bot.id,
            providerId: provider.descriptor.id,
            rotate: false
          })
          await refreshBotHost(bot.hostId)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          setSaveError(message)
          toast.error(message)
          await onSaved()
          return
        }
      }
      setSecretDrafts({})
      setClearedSecrets({})
      setRevokePending(false)
      initialRef.current = {
        nativeOn,
        externalOn: overrides.externalOn ?? nextExternalOn,
        providerId,
        autoInjectMode,
        config
      }
      await onSaved()
      toast.success(
        t('settings.memory.v2.botConfigSavedToast', 'Saved memory configuration for "{{name}}"', {
          name: bot.name || bot.id
        })
      )
      onClose()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setSaveError(message)
      toast.error(message)
    } finally {
      setSaving(false)
    }
  }

  const handleSaveClick = (): void => {
    const uniqueChanged = hasUniqueBotFieldChanged(
      schema,
      sameProviderAsSaved ? bot.externalMemory?.botConfig : undefined,
      normalizeOptionalEmptyFields(schema, stripSecretConfigFields(config, schema))
    )
    if (uniqueChanged && sameProviderAsSaved) {
      setBankSwitchOpen(true)
      return
    }
    void performSave()
  }

  const handleProvisionKey = async (rotate: boolean): Promise<void> => {
    if (!provider) {
      return
    }
    setProvisioning(true)
    setSaveError(null)
    try {
      await provisionBotMemoryKey(target, {
        botId: bot.id,
        providerId: provider.descriptor.id,
        rotate
      })
      await refreshBotHost(bot.hostId)
      await onSaved()
      toast.success(
        rotate
          ? t('settings.memory.botKeyRotated', 'Bot key rotated and saved to Keychain.')
          : t('settings.memory.botKeyProvisioned', 'Bot key provisioned and saved to Keychain.')
      )
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setSaveError(message)
      toast.error(message)
    } finally {
      setProvisioning(false)
    }
  }

  const handleAuthorizeAndSave = async (): Promise<void> => {
    setExternalOn(true)
    await performSave({ externalOn: true, provisionAfter: true })
  }

  const busy = saving || provisioning
  const providerName = provider?.descriptor.name ?? providerId ?? '—'
  const statusHint = buildStatusHint({
    t,
    takeoverActive,
    externalOn,
    hasAllConfiguredSecret,
    provider
  })
  const bankWarning = buildBankWarning({
    uniqueFields,
    schema,
    provider,
    hostBots,
    botId: bot.id,
    config,
    t
  })

  return {
    ...state,
    t,
    hostBots,
    enabledProviders,
    providerName,
    statusHint,
    bankWarning,
    requestClose,
    handleProviderChange,
    handleAutoInjectToggle,
    performSave,
    handleSaveClick,
    handleProvisionKey,
    handleAuthorizeAndSave,
    busy,
    botProviderId: botProviderId(bot)
  }
}

export type BotMemoryDrawerState = ReturnType<typeof useBotMemoryDrawer>
