import { Activity, ChevronDown, ChevronRight, Loader2, Zap } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type {
  MemoryProviderConfigValue,
  MemoryProviderDiagnoseResult,
  MemoryProviderInitializeAuthorizedBotsResult,
  PublicMemoryProviderInfo
} from '../../../../../shared/memory-providers'
import type { Bot } from '../../../../../shared/bot-types'
import {
  initStatusBadgeInfo,
  listProviderCapabilityBadges,
  providerDiagnosisBadgeInfo,
  providerStatusBadgeInfo
} from './memory-provider-presentation'
import { workerStateBadgeInfo } from './memory-provider-status-presentation'
import { LocalizedCodeText } from './MemoryCodeLabel'
import { MemoryProviderSchemaForm } from './MemoryProviderSchemaForm'
import { MemoryPluginOnboardingPanel } from './MemoryPluginOnboardingPanel'

export type MemoryPluginRowProps = {
  provider: PublicMemoryProviderInfo
  bots: readonly Bot[]
  expanded: boolean
  toggling: boolean
  diagnosing: boolean
  diagnoseResult: MemoryProviderDiagnoseResult | undefined
  diagnoseError: string | undefined
  initializing: boolean
  initResult: MemoryProviderInitializeAuthorizedBotsResult | undefined
  initError: string | undefined
  initSelectionMode: boolean
  onboardingOpen: boolean
  onboardingSelected: readonly string[]
  onToggleExpanded: () => void
  onToggleEnabled: () => void
  onDiagnose: () => void
  onToggleOnboarding: () => void
  onCancelOnboarding: () => void
  onToggleOnboardingBot: (botId: string) => void
  onInitialize: (botIds?: string[]) => void
  onInitializeSelected: (botIds: readonly string[]) => void
  onSaveAdminConfig: (payload: {
    config: Record<string, MemoryProviderConfigValue>
    secrets: Record<string, string | null>
  }) => Promise<void>
}

export function MemoryPluginRow(props: MemoryPluginRowProps): React.JSX.Element {
  const t = useTranslate()
  const { provider, bots } = props
  const {
    expanded: isExpandedProp,
    toggling,
    diagnosing,
    diagnoseResult,
    diagnoseError,
    initializing,
    initResult,
    initError,
    initSelectionMode,
    onboardingOpen,
    onboardingSelected,
    onToggleExpanded,
    onToggleEnabled,
    onDiagnose,
    onToggleOnboarding,
    onCancelOnboarding,
    onToggleOnboardingBot,
    onInitialize,
    onInitializeSelected,
    onSaveAdminConfig
  } = props
  const { descriptor } = provider
  const isExpanded = isExpandedProp
  const capabilities = listProviderCapabilityBadges(descriptor.capabilities, t)
  const statusBadge = diagnoseResult
    ? diagnoseResult.classification
      ? providerDiagnosisBadgeInfo(diagnoseResult.classification, t)
      : providerStatusBadgeInfo(diagnoseResult.status.state, t)
    : null
  const authorizedBotIds = bots
    .filter(
      (bot) => bot.externalMemory?.on === true && bot.externalMemory?.providerId === descriptor.id
    )
    .map((bot) => bot.id)
  const canAutoProvision =
    descriptor.capabilities.autoProvisionBotKey === true && provider.capabilitiesDeclared !== false
  const failedBotIds =
    initResult?.results
      .filter((result) => result.status === 'failed')
      .map((result) => result.botId) ?? []
  const eligibleOnboardingBots = bots.filter((bot) => {
    const ext = bot.externalMemory
    return !(ext?.providerId && ext.providerId !== descriptor.id)
  })
  const boundElsewhereBots = bots.filter((bot) => {
    const ext = bot.externalMemory
    return Boolean(ext?.providerId && ext.providerId !== descriptor.id)
  })

  return (
    <div key={descriptor.id} data-settings-row="" className="py-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={onToggleExpanded}
          className="flex min-w-0 flex-1 items-start gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
        >
          <span className="mt-0.5 shrink-0 text-muted-foreground">
            {isExpanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-foreground">{descriptor.name}</span>
              <Badge variant="compactMuted">v{descriptor.version}</Badge>
              <Badge variant={provider.enabled ? 'success' : 'compactMuted'}>
                {provider.enabled
                  ? t('settings.memory.pluginEnabled', 'Enabled')
                  : t('settings.memory.pluginDisabled', 'Disabled')}
              </Badge>
              <Badge
                variant={workerStateBadgeInfo(provider.workerState, t).variant}
                title={provider.workerState}
              >
                <LocalizedCodeText
                  label={workerStateBadgeInfo(provider.workerState, t).label}
                  code={provider.workerState}
                />
              </Badge>
            </div>
            {descriptor.summary ? (
              <p className="text-xs text-muted-foreground">{descriptor.summary}</p>
            ) : null}
            {provider.capabilitiesDeclared === false ? (
              <div className="flex flex-wrap gap-1 pt-0.5">
                <Badge variant="warning">
                  {t(
                    'settings.memory.capabilitiesNotDeclared',
                    'Legacy plugin — capabilities not declared'
                  )}
                </Badge>
              </div>
            ) : capabilities.length > 0 ? (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {capabilities.map((cap) => (
                  <Badge key={cap.key} variant="compactOutline">
                    {cap.label}
                  </Badge>
                ))}
              </div>
            ) : null}
            {!canAutoProvision ? (
              <p className="text-[11px] text-muted-foreground">
                {t(
                  'settings.memory.initializeUnsupportedHint',
                  'This plugin does not declare autoProvisionBotKey, so Orca cannot initialize bots automatically.'
                )}
              </p>
            ) : authorizedBotIds.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">
                {t(
                  'settings.memory.initializeNoAuthorizedBotsHint',
                  'No bots are authorized for this provider yet.'
                )}
              </p>
            ) : null}
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={initializing || !canAutoProvision || eligibleOnboardingBots.length === 0}
            onClick={onToggleOnboarding}
          >
            <Zap className="size-3" />
            {t('settings.memory.onboardingOpenAction', 'Set up bots…')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={initializing || !canAutoProvision || authorizedBotIds.length === 0}
            onClick={() => onInitialize()}
          >
            {initializing ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Zap className="size-3" />
            )}
            {t(
              'settings.memory.initializeAuthorizedBotsAction',
              'Initialize authorized bots ({{count}})',
              { count: authorizedBotIds.length }
            )}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={diagnosing}
            onClick={() => onDiagnose()}
          >
            {diagnosing ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Activity className="size-3" />
            )}
            {t('settings.memory.diagnoseAction', 'Diagnose')}
          </Button>
          <Switch
            checked={provider.enabled}
            disabled={toggling}
            aria-label={t('settings.memory.togglePluginAria', 'Toggle {{name}}', {
              name: descriptor.name
            })}
            onCheckedChange={onToggleEnabled}
          />
        </div>
      </div>

      {onboardingOpen ? (
        <MemoryPluginOnboardingPanel
          providerId={descriptor.id}
          eligibleBots={eligibleOnboardingBots}
          boundElsewhereBots={boundElsewhereBots}
          selected={onboardingSelected}
          initializing={initializing}
          onToggleBot={onToggleOnboardingBot}
          onConfirm={onInitializeSelected}
          onCancel={onCancelOnboarding}
        />
      ) : null}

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

      {initResult || initError ? (
        <div className="mt-2.5 ml-6 space-y-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
          {initError ? (
            <p role="alert" className="text-destructive">
              {initError}
            </p>
          ) : initResult ? (
            !initResult.supported ? (
              <p className="text-muted-foreground">
                {t(
                  'settings.memory.initializeUnsupported',
                  'This plugin does not declare autoProvisionBotKey, so no bots were initialized.'
                )}
              </p>
            ) : (
              <>
                <p className="text-muted-foreground">
                  {t(
                    'settings.memory.initializeSummary',
                    '{{provisioned}} initialized · {{already}} already initialized · {{failed}} failed',
                    {
                      provisioned: initResult.summary.provisioned,
                      already: initResult.summary.alreadyInitialized,
                      failed: initResult.summary.failed
                    }
                  )}
                </p>
                <ul className="space-y-1.5">
                  {initResult.results.map((result) => {
                    const statusInfo = initStatusBadgeInfo(result.status, t)
                    const failureInfo = result.failureKind
                      ? providerDiagnosisBadgeInfo(result.failureKind, t)
                      : null
                    return (
                      <li key={result.botId} className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">{result.botName}</span>
                        <Badge variant={statusInfo.variant}>{statusInfo.label}</Badge>
                        {failureInfo ? (
                          <Badge variant={failureInfo.variant}>{failureInfo.label}</Badge>
                        ) : null}
                        {result.message ? (
                          <span className="text-muted-foreground">{result.message}</span>
                        ) : null}
                        {result.configuredKeys && result.configuredKeys.length > 0 ? (
                          <span className="font-mono text-muted-foreground">
                            {result.configuredKeys.join(', ')}
                          </span>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
                {failedBotIds.length > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={initializing}
                    onClick={() =>
                      initSelectionMode
                        ? onInitializeSelected(failedBotIds)
                        : onInitialize(failedBotIds)
                    }
                  >
                    {t('settings.memory.retryFailedBotsAction', 'Retry failed bots ({{count}})', {
                      count: failedBotIds.length
                    })}
                  </Button>
                ) : null}
              </>
            )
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
            onSave={onSaveAdminConfig}
          />
        </div>
      ) : null}
    </div>
  )
}
