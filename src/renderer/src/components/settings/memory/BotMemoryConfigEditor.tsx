import { useState } from 'react'
import { ExternalLink, KeyRound, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import type { Bot } from '../../../../../shared/bot-types'
import {
  botNativeMemoryOn,
  MEMORY_AUTO_INJECT_MODES,
  stripSecretConfigFields,
  type BotExternalMemory,
  type MemoryAutoInjectMode,
  type MemoryProviderConfigValue
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import {
  provisionBotMemoryKey,
  updateBotMemorySecrets
} from '@/runtime/memory-providers/memory-providers-client'
import { useMemoryProviders } from '@/runtime/memory-providers/use-memory-providers'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { autoInjectModeLabel, runWithFinally } from './memory-provider-presentation'
import { MemoryProviderSchemaForm } from './MemoryProviderSchemaForm'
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
    const cleanConfig = stripSecretConfigFields(config, selectedProvider.descriptor.botConfigSchema)
    const saved = await update({
      externalMemory: buildExternalPatch({
        providerId: selectedProvider.descriptor.id,
        botConfig: cleanConfig
      })
    })
    if (!saved) {
      throw new Error(
        t('settings.memory.botConfigSaveFailed', 'Could not save bot memory configuration.')
      )
    }
    if (Object.keys(secrets).length > 0) {
      await updateBotMemorySecrets(target, {
        botId: bot.id,
        providerId: selectedProvider.descriptor.id,
        secrets
      })
    }
    setScopeRefreshToken((token) => token + 1)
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

      <SettingsGroup
        title={t('settings.memory.providerAndModeTitle', 'External memory plugin & mode')}
      >
        <div className="space-y-4 py-3">
          {loading ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
              <Loader2 className="size-3.5 animate-spin" />
              <span>{t('settings.memory.loadingProviders', 'Loading memory plugins…')}</span>
            </div>
          ) : error ? (
            <div className="flex items-center justify-between gap-2">
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
              <Button variant="outline" size="xs" onClick={() => void refresh()}>
                <RefreshCw className="size-3" />
                {t('settings.memory.retry', 'Retry')}
              </Button>
            </div>
          ) : enabledProviders.length === 0 ? (
            <div
              data-testid="no-enabled-memory-providers"
              className="flex flex-col items-start gap-2.5 rounded-lg border border-dashed border-border bg-muted/20 p-3.5"
            >
              <p className="text-xs font-medium text-foreground">
                {t(
                  'settings.memory.noEnabledPluginsTitle',
                  'No enabled external memory plugins available'
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.memory.noEnabledPluginsDescription',
                  'Install and enable a memory provider plugin in Memory Settings before binding a bot.'
                )}
              </p>
              {onOpenGlobalMemory ? (
                <Button variant="outline" size="xs" onClick={onOpenGlobalMemory}>
                  <ExternalLink className="size-3" />
                  {t('settings.memory.openGlobalMemory', 'Open Memory Settings')}
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`provider-select-${bot.id}`} variant="dialog-field">
                  {t('settings.memory.providerLabel', 'Memory plugin')}
                </Label>
                <Select
                  value={selectedProviderId ?? ''}
                  disabled={disabled}
                  onValueChange={(value) => void handleSelectProvider(value)}
                >
                  <SelectTrigger id={`provider-select-${bot.id}`} size="sm" className="w-full">
                    <SelectValue
                      placeholder={t('settings.memory.choosePlugin', 'Select a memory plugin…')}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {enabledProviders.map((item) => (
                      <SelectItem key={item.descriptor.id} value={item.descriptor.id}>
                        {item.descriptor.name}
                      </SelectItem>
                    ))}
                    {selectedProviderMissingOrDisabled && selectedProviderId ? (
                      <SelectItem value={selectedProviderId} disabled>
                        {selectedProvider
                          ? t('settings.memory.disabledPluginOption', '{{name}} (disabled)', {
                              name: selectedProvider.descriptor.name
                            })
                          : t('settings.memory.missingPluginOption', '{{id}} (unavailable)', {
                              id: selectedProviderId
                            })}
                      </SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`inject-mode-${bot.id}`} variant="dialog-field">
                  {t('settings.memory.autoInjectModeLabel', 'Auto-inject mode')}
                </Label>
                <Select
                  value={autoInjectMode}
                  disabled={disabled}
                  onValueChange={(value) => void handleSelectAutoInjectMode(value)}
                >
                  <SelectTrigger id={`inject-mode-${bot.id}`} size="sm" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MEMORY_AUTO_INJECT_MODES.map((mode) => (
                      <SelectItem key={mode} value={mode}>
                        {autoInjectModeLabel(mode, t)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {selectedProviderMissingOrDisabled ? (
            <div className="flex items-center gap-2 text-xs text-status-warning-text">
              <Badge variant="warning">
                {t('settings.memory.providerInactiveBadge', 'Inactive')}
              </Badge>
              <span>
                {t(
                  'settings.memory.providerInactiveNotice',
                  'Selected plugin is currently disabled or uninstalled. Enable it or choose another plugin.'
                )}
              </span>
            </div>
          ) : null}
        </div>
      </SettingsGroup>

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
