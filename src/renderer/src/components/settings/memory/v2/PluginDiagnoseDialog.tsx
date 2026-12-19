import { CheckCircle2, Loader2, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  MemoryProviderDiagnoseResult,
  PublicMemoryProviderInfo
} from '../../../../../../shared/memory-providers'
import {
  providerDiagnosisBadgeInfo,
  providerStatusBadgeInfo
} from '../memory-provider-presentation'
import { blockerInfo, workerStateBadgeInfo } from '../memory-provider-status-presentation'
import type { MemoryV2Data } from './use-memory-v2-data'
import { V2Info, V2Modal, V2Tag } from './memory-v2-ui'

export type DiagnoseState = {
  providerId: string
  loading: boolean
  error: string | null
  result: MemoryProviderDiagnoseResult | null
}

export function PluginDiagnoseDialog({
  state,
  provider,
  data,
  readinessById,
  onClose,
  onOpenBotsPage
}: {
  state: DiagnoseState
  provider: PublicMemoryProviderInfo | undefined
  data: MemoryV2Data
  readinessById: Map<string, boolean>
  onClose: () => void
  onOpenBotsPage: (openConnect?: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const name = provider?.descriptor.name ?? state.providerId
  const version = provider?.descriptor.version ?? ''
  const workerBadge = provider ? workerStateBadgeInfo(provider.workerState, t) : null
  const notReady = data.bots.filter((bot) => readinessById.get(bot.id) !== true)
  const readyCount = data.bots.length - notReady.length
  const result = state.result
  const statusBadge = result ? providerStatusBadgeInfo(result.status.state, t) : null
  const diagnosisBadge = result?.classification
    ? providerDiagnosisBadgeInfo(result.classification, t)
    : null
  const toneFor = (variant: string): 'ok' | 'danger' | 'wait' | 'neutral' =>
    variant === 'success'
      ? 'ok'
      : variant === 'destructive'
        ? 'danger'
        : variant === 'warning'
          ? 'wait'
          : 'neutral'
  return (
    <V2Modal
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
      title={t('settings.memory.diagnoseAction', 'Diagnose')}
      busy={state.loading}
      footer={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t('settings.memory.v2.closeAction', 'Close')}
          </Button>
          <Button
            type="button"
            variant="theme-accent"
            size="sm"
            onClick={() => onOpenBotsPage(notReady.length > 0)}
          >
            {notReady.length > 0
              ? t('settings.memory.v2.connectBotsAction', 'Connect bots')
              : t('settings.memory.v2.viewBotsAction', 'View bots')}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-[13px]">
        <div className="rounded-[11px] border border-border bg-muted/30 px-4 py-3">
          <p className="text-[12px] text-muted-foreground">
            {t('settings.memory.v2.pluginServiceTitle', 'Plugin service')}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">{name}</span>
            {version ? (
              <span className="font-mono text-[11.5px] text-muted-foreground">v{version}</span>
            ) : null}
            {workerBadge ? (
              <V2Tag tone={toneFor(workerBadge.variant)}>{workerBadge.label}</V2Tag>
            ) : null}
            {statusBadge ? <V2Tag tone="neutral">{statusBadge.label}</V2Tag> : null}
            {diagnosisBadge ? (
              <V2Tag tone={toneFor(diagnosisBadge.variant)}>{diagnosisBadge.label}</V2Tag>
            ) : null}
          </div>
          {state.loading ? (
            <p className="mt-2 flex items-center gap-2 text-[12.5px] text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              {t('settings.memory.diagnosing', 'Diagnosing…')}
            </p>
          ) : state.error ? (
            <p role="alert" className="mt-2 text-[12.5px] break-all text-destructive">
              {state.error}
            </p>
          ) : result?.status.message ? (
            <p className="mt-2 text-[12.5px] break-all text-muted-foreground">
              {result.status.message}
            </p>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3 rounded-[11px] border border-border bg-muted/30 px-4 py-3">
          <div>
            <p className="text-[12px] text-muted-foreground">
              {t('settings.memory.v2.adminCredentialsTitle', 'Admin credentials')}
            </p>
            <p className="mt-1 font-medium text-foreground">
              {provider?.adminSecretConfigured
                ? t('settings.memory.v2.keychainLabel', 'Host keychain')
                : t('settings.memory.v2.keychainNotSet', 'Host keychain · not configured')}
            </p>
          </div>
          <V2Tag tone={provider?.adminSecretConfigured ? 'ok' : 'wait'}>
            {provider?.adminSecretConfigured
              ? t('settings.memory.v2.statusConfigured', 'Configured')
              : t('settings.memory.v2.statusNotConfigured', 'Not configured')}
          </V2Tag>
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-[13px] font-medium text-foreground">
              {t('settings.memory.v2.externalMemoryReadinessTitle', 'External memory readiness')}
            </p>
            <V2Tag tone={readyCount === data.bots.length && data.bots.length > 0 ? 'ok' : 'wait'}>
              {readyCount}/{data.bots.length}
            </V2Tag>
          </div>
          {data.bots.length === 0 ? (
            <V2Info>{t('settings.memory.v2.diagnoseNoBots', 'No bots yet.')}</V2Info>
          ) : notReady.length === 0 ? (
            <V2Info tone="tint" className="flex items-center gap-2">
              <CheckCircle2 className="size-4 shrink-0 text-status-success" />
              {t('settings.memory.v2.allBotsReady', 'All bots can use external memory.')}
            </V2Info>
          ) : (
            <div className="space-y-2">
              {notReady.map((bot) => {
                const blockers =
                  data.takeoverState.takeover?.bots.find((entry) => entry.botId === bot.id)
                    ?.blockers ?? []
                return (
                  <div
                    key={bot.id}
                    className="rounded-[10px] border border-border bg-muted/30 px-3.5 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-foreground">{bot.name}</span>
                      <span className="flex items-center gap-1 text-[12px] text-status-warning-text">
                        <XCircle className="size-3.5" />
                        {t('settings.memory.v2.notReadyTag', 'Not ready')}
                      </span>
                    </div>
                    {blockers.length > 0 ? (
                      <ul className="mt-1.5 space-y-1 pl-4 text-[12px] text-muted-foreground">
                        {blockers.map((blocker) => (
                          <li key={blocker}>• {blockerInfo(blocker, t).label}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </V2Modal>
  )
}
