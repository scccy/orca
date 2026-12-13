import { useState } from 'react'
import { KeyRound, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost, useHostBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../../shared/bot-types'
import {
  botNativeMemoryOn,
  MEMORY_AUTO_INJECT_MODES,
  type BotExternalMemory,
  type MemoryAutoInjectMode,
  type MemoryProviderConfigValue
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { provisionBotMemoryKey } from '@/runtime/memory-providers/memory-providers-client'
import { useMemoryProviders } from '@/runtime/memory-providers/use-memory-providers'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import {
  fetchProviderFieldOptions,
  resolveBotFieldWarning,
  saveBotMemoryConfigAndReprovision
} from './bot-memory-config-actions'
import { runWithFinally } from './memory-provider-presentation'
import { MemoryProviderSchemaForm } from './MemoryProviderSchemaForm'
import { BotMemoryProviderSection } from './BotMemoryProviderSection'
import { BotMemoryScopeGrid } from './BotMemoryScopeGrid'
import { BotMemoryRecallTest } from './BotMemoryRecallTest'
import { BotMemoryLayersGroup } from './BotMemoryLayersGroup'

type UpdateBotFn = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

type BotMemoryConfigEditorProps = {
  bot: Bot
  target: RuntimeClientTarget
  update: UpdateBotFn
  disabled?: boolean
  showRecallTest?: boolean
  onOpenGlobalMemory?: () => void
}

export function BotMemoryConfigEditor({
  bot,
  target,
  update,
  disabled = false,
  showRecallTest = false,
  onOpenGlobalMemory
}: BotMemoryConfigEditorProps): React.JSX.Element {
  const t = useTranslate()
  const hostBots = useHostBots(bot.hostId, true)
  const { providers, loading, error, refresh } = useMemoryProviders(target, bot.id)
  const [provisioning, setProvisioning] = useState(false)
  const [provisionError, setProvisionError] = useState<string | null>(null)
  const [scopeRefreshToken, setScopeRefreshToken] = useState(0)

  const nativeOn = botNativeMemoryOn(bot)
  const externalMemory = bot.externalMemory
  const externalOn = externalMemory?.on ?? false
  const autoInjectMode: MemoryAutoInjectMode = externalMemory?.autoInjectMode ?? 'auto'
  const enabledProviders = providers.filter((item) => item.enabled)
  const selectedProviderId = externalMemory?.providerId ?? null
  const selectedProvider =
    providers.find((item) => item.descriptor.id === selectedProviderId) ?? null
  const selectedProviderMissingOrDisabled =
    selectedProviderId !== null && (!selectedProvider || !selectedProvider.enabled)

  const buildExternalPatch = (overrides: Partial<BotExternalMemory>): BotExternalMemory => {
    const providerId =
      overrides.providerId === undefined ? selectedProviderId : overrides.providerId
    return {
      ...(providerId === selectedProviderId ? externalMemory : {}),
      on: externalOn,
      providerId,
      autoInjectMode,
      ...overrides
    }
  }

  const handleToggleNativeMemory = async (next: boolean): Promise<void> => {
    await update({ nativeMemory: { on: next } })
  }

  const handleToggleExternalMemory = async (next: boolean): Promise<void> => {
    const defaultProviderId =
      selectedProviderId ??
      (next && enabledProviders.length === 1 ? enabledProviders[0].descriptor.id : null)
    await update({
      externalMemory: buildExternalPatch({ on: next, providerId: defaultProviderId })
    })
  }

  const handleSelectProvider = async (nextProviderId: string): Promise<void> => {
    if (nextProviderId === selectedProviderId) {
      return
    }
    const saved = await update({
      externalMemory: buildExternalPatch({ providerId: nextProviderId })
    })
    if (!saved) {
      return
    }
    setProvisionError(null)
    setScopeRefreshToken((token) => token + 1)
  }

  const handleSelectAutoInjectMode = async (rawValue: string): Promise<void> => {
    const mode = MEMORY_AUTO_INJECT_MODES.find((candidate) => candidate === rawValue)
    if (!mode) {
      return
    }
    await update({
      externalMemory: buildExternalPatch({ autoInjectMode: mode })
    })
  }

  const handleSaveBotConfig = async ({
    config,
    secrets
  }: {
    config: Record<string, MemoryProviderConfigValue>
    secrets: Record<string, string | null>
  }): Promise<void> => {
    if (!selectedProvider) {
      return
    }
    const result = await saveBotMemoryConfigAndReprovision({
      bot,
      target,
      selectedProvider,
      config,
      secrets,
      saveBotConfig: (cleanConfig) =>
        update({
          externalMemory: buildExternalPatch({
            providerId: selectedProvider.descriptor.id,
            botConfig: cleanConfig
          })
        }),
      refreshProviders: refresh,
      t
    })
    setScopeRefreshToken((token) => token + 1)
    if (result.reprovisioned) {
      setProvisionError(null)
      toast.success(
        t(
          'settings.memory.botConfigSavedAndReprovisioned',
          'Bot memory configuration saved and bot key re-provisioned.'
        )
      )
      return
    }
    if (result.reprovisionError) {
      setProvisionError(result.reprovisionError)
    }
    toast.success(t('settings.memory.botConfigSaved', 'Bot memory configuration saved.'))
  }

  const handleProvisionBotKey = async (rotate: boolean): Promise<void> => {
    if (!selectedProvider) {
      return
    }
    setProvisioning(true)
    setProvisionError(null)
    await runWithFinally(
      async () => {
        try {
          await provisionBotMemoryKey(target, {
            botId: bot.id,
            providerId: selectedProvider.descriptor.id,
            rotate
          })
          await Promise.all([refresh(), refreshBotHost(bot.hostId)])
          setScopeRefreshToken((token) => token + 1)
          toast.success(
            rotate
              ? t('settings.memory.botKeyRotated', 'Bot key rotated and saved to Keychain.')
              : t('settings.memory.botKeyProvisioned', 'Bot key provisioned and saved to Keychain.')
          )
        } catch (err) {
          setProvisionError(err instanceof Error ? err.message : String(err))
        }
      },
      () => setProvisioning(false)
    )
  }

  const botHasAnySecretConfigured = Boolean(
    selectedProvider &&
    selectedProvider.descriptor.botConfigSchema.some(
      (field) => field.secret && selectedProvider.botSecretConfigured?.[field.key]
    )
  )

  return (
    <div className="space-y-6">
      <BotMemoryLayersGroup
        botId={bot.id}
        nativeOn={nativeOn}
        externalOn={externalOn}
        disabled={disabled}
        onToggleNative={(checked) => void handleToggleNativeMemory(checked)}
        onToggleExternal={(checked) => void handleToggleExternalMemory(checked)}
      />

      <BotMemoryProviderSection
        botId={bot.id}
        loading={loading}
        error={error}
        disabled={disabled}
        enabledProviders={enabledProviders}
        selectedProviderId={selectedProviderId}
        selectedProvider={selectedProvider}
        selectedProviderMissingOrDisabled={selectedProviderMissingOrDisabled}
        autoInjectMode={autoInjectMode}
        onRefresh={() => void refresh()}
        onOpenGlobalMemory={onOpenGlobalMemory}
        onSelectProvider={(value) => void handleSelectProvider(value)}
        onSelectAutoInjectMode={(value) => void handleSelectAutoInjectMode(value)}
      />

      {selectedProvider && selectedProvider.enabled ? (
        <>
          <SettingsGroup
            title={t('settings.memory.botCredentialsTitle', 'Bot credentials & configuration')}
            description={t(
              'settings.memory.botCredentialsDescription',
              'Bot secrets are stored in Keychain and never written to bot.json. Global admin credentials are not exposed here.'
            )}
          >
            <div className="space-y-3 py-3">
              <MemoryProviderSchemaForm
                key={`${bot.id}:${selectedProvider.descriptor.id}`}
                schema={selectedProvider.descriptor.botConfigSchema}
                savedValues={externalMemory?.botConfig}
                secretConfigured={selectedProvider.botSecretConfigured}
                disabled={disabled}
                loadFieldOptions={(fieldKey) =>
                  fetchProviderFieldOptions(
                    target,
                    selectedProvider.descriptor.id,
                    fieldKey,
                    bot.id
                  )
                }
                getFieldWarning={(fieldKey, value) =>
                  resolveBotFieldWarning({
                    schema: selectedProvider.descriptor.botConfigSchema,
                    hostBots,
                    currentBotId: bot.id,
                    providerId: selectedProvider.descriptor.id,
                    fieldKey,
                    value,
                    t
                  })
                }
                onSave={handleSaveBotConfig}
                extraActions={
                  selectedProvider.descriptor.capabilities.autoProvisionBotKey ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={disabled || provisioning}
                      onClick={() => void handleProvisionBotKey(botHasAnySecretConfigured)}
                    >
                      {provisioning ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <KeyRound className="size-3.5" />
                      )}
                      {botHasAnySecretConfigured
                        ? t('settings.memory.rotateBotKey', 'Rotate bot key')
                        : t('settings.memory.provisionBotKey', 'Auto-provision bot key')}
                    </Button>
                  ) : null
                }
              />
              {provisionError ? (
                <p role="alert" className="text-xs text-destructive">
                  {provisionError}
                </p>
              ) : null}
            </div>
          </SettingsGroup>

          <SettingsGroup
            title={t('settings.memory.scopesTitle', 'Memory scope bindings')}
            description={t(
              'settings.memory.scopesDescription',
              'Permissions and storage scopes declared by the selected memory plugin for this bot.'
            )}
          >
            <div className="py-3">
              <BotMemoryScopeGrid
                target={target}
                botId={bot.id}
                providerId={selectedProvider.descriptor.id}
                refreshToken={scopeRefreshToken}
              />
            </div>
          </SettingsGroup>

          {showRecallTest ? (
            <SettingsGroup
              title={t('settings.memory.recallTestTitle', 'Recall self-test')}
              description={t(
                'settings.memory.recallTestDescription',
                'Query the active memory plugin as this bot to verify retrieval and scope routing.'
              )}
            >
              <div className="py-3">
                <BotMemoryRecallTest
                  target={target}
                  botId={bot.id}
                  providerId={selectedProvider.descriptor.id}
                  disabled={disabled}
                />
              </div>
            </SettingsGroup>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
