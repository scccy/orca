import { useEffect, useState } from 'react'
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Loader2,
  Puzzle,
  RefreshCw,
  ShieldCheck
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import type {
  MemoryProviderConfigValue,
  MemoryProviderDelegation,
  MemoryProviderDiagnoseResult,
  PublicMemoryProviderInfo
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  diagnoseMemoryProvider,
  getMemoryProviderDelegation,
  onMemoryProvidersChanged,
  setMemoryProviderDelegation,
  setMemoryProviderEnabled,
  updateMemoryProviderAdminConfig
} from '@/runtime/memory-providers/memory-providers-client'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { openPluginsSettings } from '../navigation/open-plugins-settings'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import {
  listProviderCapabilityBadges,
  providerStatusBadgeInfo,
  runWithFinally
} from './memory-provider-presentation'
import { MemoryProviderSchemaForm } from './MemoryProviderSchemaForm'

const NO_DELEGATE_VALUE = '__none__'

type MemoryPluginsSectionProps = {
  target: RuntimeClientTarget
  providers: readonly PublicMemoryProviderInfo[]
  loading: boolean
  error: string | null
  onRefresh: () => Promise<void>
}

export function MemoryPluginsSection({
  target,
  providers,
  loading,
  error,
  onRefresh
}: MemoryPluginsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRuntimeTargetHostId(target)
  const bots = useHostBots(hostId)
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [diagnosingId, setDiagnosingId] = useState<string | null>(null)
  const [diagnoseResults, setDiagnoseResults] = useState<
    Record<string, MemoryProviderDiagnoseResult>
  >({})
  const [diagnoseErrors, setDiagnoseErrors] = useState<Record<string, string>>({})
  const [delegation, setDelegation] = useState<MemoryProviderDelegation | null>(null)
  const [delegationSaving, setDelegationSaving] = useState(false)

  useEffect(() => {
    let canceled = false
    const loadDelegation = async (): Promise<void> => {
      try {
        const next = await getMemoryProviderDelegation(target)
        if (!canceled) {
          setDelegation(next)
        }
      } catch {
        if (!canceled) {
          setDelegation(null)
        }
      }
    }
    void loadDelegation()
    const unsubscribe = onMemoryProvidersChanged(() => {
      void loadDelegation()
    }, hostId)
    return () => {
      canceled = true
      unsubscribe()
    }
  }, [hostId, target])

  const handleToggleEnabled = async (provider: PublicMemoryProviderInfo): Promise<void> => {
    const providerId = provider.descriptor.id
    setTogglingId(providerId)
    await runWithFinally(
      async () => {
        try {
          await setMemoryProviderEnabled(target, providerId, !provider.enabled)
          await onRefresh()
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err))
        }
      },
      () => setTogglingId(null)
    )
  }

  const handleDiagnose = async (providerId: string): Promise<void> => {
    setDiagnosingId(providerId)
    setDiagnoseErrors((prev) => ({ ...prev, [providerId]: '' }))
    await runWithFinally(
      async () => {
        try {
          const result = await diagnoseMemoryProvider(target, { providerId })
          setDiagnoseResults((prev) => ({ ...prev, [providerId]: result }))
        } catch (err) {
          setDiagnoseErrors((prev) => ({
            ...prev,
            [providerId]: err instanceof Error ? err.message : String(err)
          }))
        }
      },
      () => setDiagnosingId(null)
    )
  }

  const handleSaveAdminConfig = async (
    providerId: string,
    payload: {
      config: Record<string, MemoryProviderConfigValue>
      secrets: Record<string, string | null>
    }
  ): Promise<void> => {
    await updateMemoryProviderAdminConfig(target, {
      providerId,
      adminConfig: payload.config,
      secrets: payload.secrets
    })
    await onRefresh()
    toast.success(t('settings.memory.adminConfigSaved', 'Admin configuration saved.'))
  }

  const handleDelegationChange = async (value: string): Promise<void> => {
    const delegateBotId = value === NO_DELEGATE_VALUE ? null : value
    setDelegationSaving(true)
    await runWithFinally(
      async () => {
        try {
          const updated = await setMemoryProviderDelegation(target, { delegateBotId })
          setDelegation(updated)
          toast.success(t('settings.memory.delegationSaved', 'Delegation settings updated.'))
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err))
        }
      },
      () => setDelegationSaving(false)
    )
  }

  return (
    <div className="space-y-6">
      <SettingsGroup
        title={t('settings.memory.pluginsSectionTitle', 'Installed memory plugins')}
        description={t(
          'settings.memory.pluginsSectionDescription',
          'Configure installed external memory provider plugins and Keychain-managed admin credentials.'
        )}
        action={
          <Button variant="ghost" size="xs" onClick={() => void onRefresh()} disabled={loading}>
            <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
            {t('settings.memory.refresh', 'Refresh')}
          </Button>
        }
      >
        {loading && providers.length === 0 ? (
          <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground" role="status">
            <Loader2 className="size-3.5 animate-spin" />
            <span>{t('settings.memory.loadingPlugins', 'Loading memory plugins…')}</span>
          </div>
        ) : error ? (
          <div className="flex items-center justify-between gap-2 py-4">
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
            <Button variant="outline" size="xs" onClick={() => void onRefresh()}>
              {t('settings.memory.retry', 'Retry')}
            </Button>
          </div>
        ) : providers.length === 0 ? (
          <div
            data-testid="memory-plugins-empty-state"
            className="flex flex-col items-start gap-3 py-5"
          >
            <div className="flex items-center gap-2 text-sm font-medium text-foreground">
              <Puzzle className="size-4 text-muted-foreground" />
              <span>
                {t('settings.memory.noPluginsInstalledTitle', 'No memory plugins installed')}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t(
                'settings.memory.noPluginsInstalledDescription',
                'External memory providers are supplied by Orca plugins contributing memoryProviders. Install and approve a memory plugin to connect external storage, shared knowledge bases, and automatic recall.'
              )}
            </p>
            <Button variant="outline" size="sm" onClick={openPluginsSettings}>
              {t('settings.memory.openPluginsAction', 'Browse Plugins')}
            </Button>
          </div>
        ) : (
          providers.map((provider) => {
            const { descriptor } = provider
            const isExpanded = Boolean(expandedIds[descriptor.id])
            const capabilities = listProviderCapabilityBadges(descriptor.capabilities, t)
            const diagnoseResult = diagnoseResults[descriptor.id]
            const diagnoseError = diagnoseErrors[descriptor.id]
            const statusBadge = diagnoseResult
              ? providerStatusBadgeInfo(diagnoseResult.status.state, t)
              : null

            return (
              <div key={descriptor.id} data-settings-row="" className="py-3.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() =>
                      setExpandedIds((prev) => ({
                        ...prev,
                        [descriptor.id]: !prev[descriptor.id]
                      }))
                    }
                    className="flex min-w-0 flex-1 items-start gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
                  >
                    <span className="mt-0.5 shrink-0 text-muted-foreground">
                      {isExpanded ? (
                        <ChevronDown className="size-4" />
                      ) : (
                        <ChevronRight className="size-4" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">
                          {descriptor.name}
                        </span>
                        <Badge variant="compactMuted">v{descriptor.version}</Badge>
                        <Badge variant={provider.enabled ? 'success' : 'compactMuted'}>
                          {provider.enabled
                            ? t('settings.memory.pluginEnabled', 'Enabled')
                            : t('settings.memory.pluginDisabled', 'Disabled')}
                        </Badge>
                        <Badge variant="compactSubtle">{provider.workerState}</Badge>
                      </div>
                      {descriptor.summary ? (
                        <p className="text-xs text-muted-foreground">{descriptor.summary}</p>
                      ) : null}
                      {capabilities.length > 0 ? (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {capabilities.map((cap) => (
                            <Badge key={cap.key} variant="compactOutline">
                              {cap.label}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={diagnosingId === descriptor.id}
                      onClick={() => void handleDiagnose(descriptor.id)}
                    >
                      {diagnosingId === descriptor.id ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Activity className="size-3" />
                      )}
                      {t('settings.memory.diagnoseAction', 'Diagnose')}
                    </Button>
                    <Switch
                      checked={provider.enabled}
                      disabled={togglingId === descriptor.id}
                      aria-label={t('settings.memory.togglePluginAria', 'Toggle {{name}}', {
                        name: descriptor.name
                      })}
                      onCheckedChange={() => void handleToggleEnabled(provider)}
                    />
                  </div>
                </div>

                {diagnoseResult || diagnoseError ? (
                  <div className="mt-2.5 ml-6 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
                    {diagnoseError ? (
                      <p role="alert" className="text-destructive">
                        {diagnoseError}
                      </p>
                    ) : diagnoseResult && statusBadge ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
                        {diagnoseResult.status.message ? (
                          <span className="text-foreground">{diagnoseResult.status.message}</span>
                        ) : null}
                        {typeof diagnoseResult.status.latencyMs === 'number' ? (
                          <span className="font-mono text-muted-foreground">
                            {t('settings.memory.latencyMs', '{{ms}} ms', {
                              ms: diagnoseResult.status.latencyMs
                            })}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {isExpanded ? (
                  <div className="mt-3 ml-6 border-t border-border/70 pt-3">
                    <MemoryProviderSchemaForm
                      key={descriptor.id}
                      schema={descriptor.adminConfigSchema}
                      savedValues={provider.adminConfig}
                      secretConfigured={provider.adminSecretConfigured}
                      onSave={(payload) => handleSaveAdminConfig(descriptor.id, payload)}
                    />
                  </div>
                ) : null}
              </div>
            )
          })
        )}
      </SettingsGroup>

      <SettingsGroup
        title={t('settings.memory.delegationTitle', 'Main bot delegation')}
        description={t(
          'settings.memory.delegationDescription',
          'Delegate memory provisioning, project knowledge base creation, and diagnostics to one main bot via controlled RPC without exposing plaintext admin credentials.'
        )}
      >
        <div
          data-settings-row=""
          className="flex flex-wrap items-center justify-between gap-4 py-3"
        >
          <div className="flex min-w-0 items-center gap-2">
            <ShieldCheck className="size-4 shrink-0 text-muted-foreground" />
            <div className="space-y-0.5">
              <p className="text-[13px] font-medium text-foreground">
                {t('settings.memory.delegateBotLabel', 'Delegate main bot')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.memory.delegateBotHint',
                  'Controlled RPC only — root_key and admin secrets stay in host Keychain.'
                )}
              </p>
            </div>
          </div>

          <Select
            value={delegation?.delegateBotId ?? NO_DELEGATE_VALUE}
            disabled={delegationSaving}
            onValueChange={(value) => void handleDelegationChange(value)}
          >
            <SelectTrigger
              size="sm"
              aria-label={t('settings.memory.delegateBotLabel', 'Delegate main bot')}
              className="w-56"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_DELEGATE_VALUE}>
                {t('settings.memory.delegateNone', 'None (Owner only)')}
              </SelectItem>
              {bots.map((bot) => (
                <SelectItem key={bot.id} value={bot.id}>
                  {bot.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </SettingsGroup>
    </div>
  )
}
