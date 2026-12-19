import { useMemo, useState } from 'react'
import { Loader2, RefreshCw, Settings2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import {
  diagnoseMemoryProvider,
  initializeAuthorizedMemoryBots,
  setMemoryProviderEnabled
} from '@/runtime/memory-providers/memory-providers-client'
import type {
  MemoryProviderInitializeAuthorizedBotsResult,
  PublicMemoryProviderInfo
} from '../../../../../../shared/memory-providers'
import type { MemoryV2Data } from './use-memory-v2-data'
import { botProviderId, botReadiness } from './memory-v2-helpers'
import { V2Info, V2Panel, V2SectionHead } from './memory-v2-ui'
import { PluginPanel } from './PluginPanel'
import { PluginInitDialog } from './PluginInitDialog'
import { PluginDiagnoseDialog, type DiagnoseState } from './PluginDiagnoseDialog'

export function PluginsPage({
  data,
  onOpenBotsPage
}: {
  data: MemoryV2Data
  onOpenBotsPage: (openConnect?: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [adminEditorId, setAdminEditorId] = useState<string | null>(null)
  const [diagnoseState, setDiagnoseState] = useState<DiagnoseState | null>(null)
  const [initTargetId, setInitTargetId] = useState<string | null>(null)
  const [initBusy, setInitBusy] = useState(false)
  const [initError, setInitError] = useState<string | null>(null)
  const [initResult, setInitResult] = useState<MemoryProviderInitializeAuthorizedBotsResult | null>(
    null
  )

  const takeoverActive = data.takeoverState.takeover?.active === true
  const serverReadyById = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const entry of data.takeoverState.takeover?.bots ?? []) {
      map.set(entry.botId, entry.ready)
    }
    return map
  }, [data.takeoverState.takeover])

  const readinessById = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const bot of data.bots) {
      const boundProviderId = botProviderId(bot) ?? data.provider?.descriptor.id
      const provider =
        data.providers.find((entry) => entry.descriptor.id === boundProviderId) ?? data.provider
      const local = botReadiness(bot, provider, data.botSecrets[bot.id])
      if (local.status === 'off' || local.status === 'pluginDisabled') {
        map.set(bot.id, false)
        continue
      }
      map.set(bot.id, serverReadyById.get(bot.id) ?? local.ready)
    }
    return map
  }, [data.bots, data.provider, data.providers, data.botSecrets, serverReadyById])
  const readyCount = data.bots.filter((bot) => readinessById.get(bot.id) === true).length
  const pendingCount = data.bots.length - readyCount

  const authorizedBotsFor = (provider: PublicMemoryProviderInfo): string[] =>
    data.bots
      .filter(
        (bot) =>
          bot.externalMemory?.on === true &&
          bot.externalMemory?.providerId === provider.descriptor.id
      )
      .map((bot) => bot.id)

  const canInitialize = (provider: PublicMemoryProviderInfo): boolean =>
    provider.enabled &&
    provider.descriptor.capabilities.autoProvisionBotKey === true &&
    authorizedBotsFor(provider).length > 0

  const handleToggleEnabled = async (
    provider: PublicMemoryProviderInfo,
    next: boolean
  ): Promise<void> => {
    if (togglingId) {
      return
    }
    setTogglingId(provider.descriptor.id)
    try {
      await setMemoryProviderEnabled(data.target, provider.descriptor.id, next)
      await data.refreshAll()
      toast.success(
        next
          ? t('settings.memory.pluginEnabledToast', 'Enabled {{name}}', {
              name: provider.descriptor.name
            })
          : t('settings.memory.pluginDisabledToast', 'Disabled {{name}}', {
              name: provider.descriptor.name
            })
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
      await data.refreshAll()
    } finally {
      setTogglingId(null)
    }
  }

  const openDiagnose = async (provider: PublicMemoryProviderInfo): Promise<void> => {
    setDiagnoseState({
      providerId: provider.descriptor.id,
      loading: true,
      error: null,
      result: null
    })
    try {
      const result = await diagnoseMemoryProvider(data.target, {
        providerId: provider.descriptor.id
      })
      setDiagnoseState({
        providerId: provider.descriptor.id,
        loading: false,
        error: null,
        result
      })
    } catch (err) {
      setDiagnoseState({
        providerId: provider.descriptor.id,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
        result: null
      })
    }
  }

  const openInit = (provider: PublicMemoryProviderInfo): void => {
    setInitTargetId(provider.descriptor.id)
    setInitError(null)
    setInitResult(null)
  }

  const confirmInit = async (provider: PublicMemoryProviderInfo): Promise<void> => {
    if (initBusy) {
      return
    }
    const botIds = authorizedBotsFor(provider)
    if (botIds.length === 0) {
      return
    }
    setInitBusy(true)
    setInitError(null)
    try {
      const result = await initializeAuthorizedMemoryBots(data.target, {
        providerId: provider.descriptor.id,
        botIds
      })
      setInitResult(result)
      await data.refreshAll()
      refreshBotHost(data.hostId)
      const failures = result.results.filter((entry) => entry.status === 'failed')
      if (failures.length > 0) {
        toast.error(
          t(
            'settings.memory.v2.initPartialFailureToast',
            'Memory-bank initialization failed for {{count}} bots',
            { count: failures.length }
          )
        )
      } else if (result.summary.failed === 0) {
        toast.success(
          t('settings.memory.v2.initDoneToast', 'Memory-bank initialization check completed')
        )
      }
    } catch (err) {
      setInitError(err instanceof Error ? err.message : String(err))
    } finally {
      setInitBusy(false)
    }
  }

  const initProvider = data.providers.find((entry) => entry.descriptor.id === initTargetId)
  const initBotIds = initProvider ? authorizedBotsFor(initProvider) : []
  const initProvidersSupported = initProvider
    ? Boolean(initProvider.descriptor.capabilities.autoProvisionBotKey && initProvider.enabled)
    : false

  if (data.providersLoading && data.providers.length === 0) {
    return (
      <div className="flex items-center gap-2 py-10 text-[13px] text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t('settings.memory.loadingProviders', 'Loading memory plugins…')}
      </div>
    )
  }

  if (data.providersError && data.providers.length === 0) {
    return (
      <V2Info tone="warn" className="flex flex-wrap items-center justify-between gap-2">
        <span role="alert" className="break-all">
          {data.providersError}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={() => void data.refreshAll()}>
          <RefreshCw className="size-3.5" />
          {t('settings.memory.v2.retryAction', 'Retry')}
        </Button>
      </V2Info>
    )
  }

  return (
    <div className="space-y-1">
      <V2SectionHead
        title={t('settings.memory.v2.pluginsPageTitle', 'Installed plugins')}
        subtitle={t(
          'settings.memory.v2.pluginsPageSubtitle',
          'Manage external memory services and admin credentials.'
        )}
      />

      {data.providers.length === 0 ? (
        <V2Info data-testid="v2-plugins-empty">
          <p className="font-medium text-foreground">
            {t('settings.memory.noPluginsInstalledTitle', 'No memory plugins installed')}
          </p>
          <p className="mt-1">
            {t(
              'settings.memory.noPluginsInstalledDescription',
              'Install a memory plugin to enable external memory for your Bots.'
            )}
          </p>
        </V2Info>
      ) : null}

      {data.providers.map((provider) => (
        <PluginPanel
          key={provider.descriptor.id}
          data={data}
          provider={provider}
          takeoverActive={takeoverActive}
          readyCount={readyCount}
          pendingCount={pendingCount}
          busyToggle={togglingId === provider.descriptor.id}
          adminEditorId={adminEditorId}
          setAdminEditorId={setAdminEditorId}
          onToggleEnabled={(next) => void handleToggleEnabled(provider, next)}
          onDiagnose={() => void openDiagnose(provider)}
          onOpenBotsPage={onOpenBotsPage}
        />
      ))}

      {data.providers.length > 0 ? (
        <>
          <V2SectionHead
            title={t('settings.memory.v2.kbMaintenanceTitle', 'Memory bank maintenance')}
          />
          <V2Panel>
            {data.providers.map((provider) => {
              const descriptor = provider.descriptor
              const candidates = authorizedBotsFor(provider)
              const supported = Boolean(descriptor.capabilities.autoProvisionBotKey)
              return (
                <div
                  key={descriptor.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-4"
                >
                  <div className="min-w-0">
                    <p className="text-[13px] leading-5 font-medium text-foreground">
                      {t(
                        'settings.memory.v2.initAuthorizedBotsTitle',
                        'Initialize memory banks for authorized bots'
                      )}
                    </p>
                    <p className="mt-0.5 text-[12.5px] leading-5 text-muted-foreground">
                      {!supported
                        ? t(
                            'settings.memory.v2.initUnsupported',
                            'The current plugin does not support automatic bot key and memory-bank provisioning.'
                          )
                        : candidates.length === 0
                          ? t(
                              'settings.memory.v2.initNoAuthorizedBots',
                              'No bots are authorized for {{name}} yet.',
                              { name: descriptor.name }
                            )
                          : t(
                              'settings.memory.v2.initCandidatesHint',
                              'Checks memory banks for {{count}} authorized bots and fills in missing bindings.',
                              { count: candidates.length }
                            )}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={!canInitialize(provider)}
                    data-testid={`v2-plugin-init-${descriptor.id}`}
                    onClick={() => openInit(provider)}
                  >
                    <Settings2 className="size-3.5" />
                    {t('settings.memory.v2.initAction', 'Initialize')}
                    {candidates.length > 0 ? ` (${candidates.length})` : ''}
                  </Button>
                </div>
              )
            })}
          </V2Panel>
        </>
      ) : null}

      {diagnoseState ? (
        <PluginDiagnoseDialog
          state={diagnoseState}
          provider={data.providers.find(
            (entry) => entry.descriptor.id === diagnoseState.providerId
          )}
          data={data}
          readinessById={readinessById}
          onClose={() => setDiagnoseState(null)}
          onOpenBotsPage={(openConnect) => {
            setDiagnoseState(null)
            onOpenBotsPage(openConnect)
          }}
        />
      ) : null}

      {initProvider ? (
        <PluginInitDialog
          data={data}
          botIds={initBotIds}
          supported={initProvidersSupported}
          busy={initBusy}
          error={initError}
          result={initResult}
          onConfirm={() => void confirmInit(initProvider)}
          onClose={() => {
            setInitTargetId(null)
            setInitResult(null)
            setInitError(null)
          }}
        />
      ) : null}
    </div>
  )
}
