import { useEffect, useState } from 'react'
import { Loader2, Puzzle, RefreshCw, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import type {
  MemoryProviderConfigValue,
  MemoryProviderDelegation,
  MemoryProviderDiagnoseResult,
  MemoryProviderInitializeAuthorizedBotsResult,
  PublicMemoryProviderInfo
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  diagnoseMemoryProvider,
  getMemoryProviderDelegation,
  initializeAuthorizedMemoryBots,
  onMemoryProvidersChanged,
  setMemoryProviderDelegation,
  setMemoryProviderEnabled,
  updateMemoryProviderAdminConfig
} from '@/runtime/memory-providers/memory-providers-client'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { openPluginsSettings } from '../navigation/open-plugins-settings'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { runWithFinally } from './memory-provider-presentation'
import { MemoryPluginRow } from './MemoryPluginRow'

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
  const [initializingId, setInitializingId] = useState<string | null>(null)
  const [initResults, setInitResults] = useState<
    Record<string, MemoryProviderInitializeAuthorizedBotsResult>
  >({})
  const [initErrors, setInitErrors] = useState<Record<string, string>>({})
  const [onboardingOpenId, setOnboardingOpenId] = useState<string | null>(null)
  const [onboardingSelectedIds, setOnboardingSelectedIds] = useState<Record<string, string[]>>({})
  const [initSelectionModes, setInitSelectionModes] = useState<Record<string, boolean>>({})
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

  const runInitialize = async (
    providerId: string,
    options: { botIds?: string[]; selectedBotIds?: string[] }
  ): Promise<void> => {
    setInitializingId(providerId)
    setInitErrors((prev) => ({ ...prev, [providerId]: '' }))
    await runWithFinally(
      async () => {
        try {
          const result = await initializeAuthorizedMemoryBots(target, {
            providerId,
            ...(options.botIds && options.botIds.length > 0 ? { botIds: options.botIds } : {}),
            ...(options.selectedBotIds && options.selectedBotIds.length > 0
              ? { selectedBotIds: options.selectedBotIds }
              : {})
          })
          setInitResults((prev) => ({ ...prev, [providerId]: result }))
          setInitSelectionModes((prev) => ({
            ...prev,
            [providerId]: options.selectedBotIds !== undefined
          }))
          if (options.selectedBotIds !== undefined) {
            setOnboardingSelectedIds((prev) => ({ ...prev, [providerId]: [] }))
            setOnboardingOpenId((prev) => (prev === providerId ? null : prev))
          }
          if (!result.supported) {
            return
          }
          if (result.summary.failed > 0) {
            toast.error(
              t(
                'settings.memory.initializePartialToast',
                '{{failed}} of {{total}} authorized bots failed to initialize.',
                { failed: result.summary.failed, total: result.summary.total }
              )
            )
          } else {
            toast.success(
              t(
                'settings.memory.initializeDoneToast',
                'Checked {{total}} authorized bots: {{provisioned}} initialized, {{already}} already initialized.',
                {
                  total: result.summary.total,
                  provisioned: result.summary.provisioned,
                  already: result.summary.alreadyInitialized
                }
              )
            )
          }
        } catch (err) {
          setInitErrors((prev) => ({
            ...prev,
            [providerId]: err instanceof Error ? err.message : String(err)
          }))
        }
      },
      () => setInitializingId(null)
    )
  }

  const handleInitialize = async (providerId: string, botIds?: string[]): Promise<void> => {
    await runInitialize(providerId, botIds ? { botIds } : {})
  }

  const toggleOnboardingBot = (providerId: string, botId: string): void => {
    setOnboardingSelectedIds((prev) => {
      const current = prev[providerId] ?? []
      return {
        ...prev,
        [providerId]: current.includes(botId)
          ? current.filter((id) => id !== botId)
          : [...current, botId]
      }
    })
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
            <div role="alert" className="space-y-1 text-xs text-destructive">
              <p>
                {t(
                  'settings.memory.loadFailed',
                  'Could not load memory plugins. Check the connection and try again.'
                )}
              </p>
              <p className="text-muted-foreground">{error}</p>
            </div>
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
            const id = provider.descriptor.id
            return (
              <MemoryPluginRow
                key={id}
                provider={provider}
                bots={bots}
                expanded={Boolean(expandedIds[id])}
                toggling={togglingId === id}
                diagnosing={diagnosingId === id}
                diagnoseResult={diagnoseResults[id]}
                diagnoseError={diagnoseErrors[id]}
                initializing={initializingId === id}
                initResult={initResults[id]}
                initError={initErrors[id]}
                initSelectionMode={initSelectionModes[id] === true}
                onboardingOpen={onboardingOpenId === id}
                onboardingSelected={onboardingSelectedIds[id] ?? []}
                onToggleExpanded={() => setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))}
                onToggleEnabled={() => void handleToggleEnabled(provider)}
                onDiagnose={() => void handleDiagnose(id)}
                onToggleOnboarding={() => setOnboardingOpenId((prev) => (prev === id ? null : id))}
                onCancelOnboarding={() => setOnboardingOpenId(null)}
                onToggleOnboardingBot={(botId) => toggleOnboardingBot(id, botId)}
                onInitialize={(botIds) => void handleInitialize(id, botIds)}
                onInitializeSelected={(botIds) =>
                  void runInitialize(id, { selectedBotIds: [...botIds] })
                }
                onSaveAdminConfig={(payload) => handleSaveAdminConfig(id, payload)}
              />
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
