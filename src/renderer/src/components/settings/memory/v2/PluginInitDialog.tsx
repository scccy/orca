import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { MemoryProviderInitializeAuthorizedBotsResult } from '../../../../../../shared/memory-providers'
import { initStatusBadgeInfo } from '../memory-provider-presentation'
import type { MemoryV2Data } from './use-memory-v2-data'
import { V2Info, V2Modal, V2Tag } from './memory-v2-ui'

export function PluginInitDialog({
  data,
  botIds,
  supported,
  busy,
  error,
  result,
  onConfirm,
  onClose
}: {
  data: MemoryV2Data
  botIds: string[]
  supported: boolean
  busy: boolean
  error: string | null
  result: MemoryProviderInitializeAuthorizedBotsResult | null
  onConfirm: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const botNameOf = (botId: string): string =>
    data.bots.find((bot) => bot.id === botId)?.name ?? botId
  return (
    <V2Modal
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose()
        }
      }}
      title={t('settings.memory.v2.initModalTitle', 'Initialize memory banks?')}
      busy={busy}
      footer={
        result ? (
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t('settings.memory.v2.closeAction', 'Close')}
          </Button>
        ) : (
          <>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>
              {t('settings.memory.cancelAction', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="theme-accent"
              size="sm"
              disabled={busy || !supported || botIds.length === 0}
              data-testid="v2-init-confirm"
              onClick={onConfirm}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.memory.v2.initConfirmAction', 'Initialize ({{count}})', {
                count: botIds.length
              })}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-3">
        <p className="text-[13px] leading-5 text-muted-foreground">
          {t(
            'settings.memory.v2.initModalBody',
            'Checks the memory banks of {{names}} and fills in missing bindings. Existing content and memory switches are unchanged.',
            {
              names:
                botIds.length > 0
                  ? botIds.map((id) => botNameOf(id)).join('、')
                  : t('settings.memory.v2.noBots', 'No bots')
            }
          )}
        </p>
        {!supported ? (
          <V2Info tone="warn">
            {t(
              'settings.memory.v2.initUnsupported',
              'The current plugin does not support automatic bot key and memory-bank provisioning.'
            )}
          </V2Info>
        ) : null}
        {error ? (
          <V2Info tone="warn">
            <span role="alert" className="break-all">
              {error}
            </span>
          </V2Info>
        ) : null}
        {result ? (
          <div className="space-y-2">
            {result.results.map((entry) => {
              const badge = initStatusBadgeInfo(entry.status, t)
              return (
                <div
                  key={entry.botId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border bg-muted/30 px-3 py-2 text-[12.5px]"
                >
                  <span className="font-medium text-foreground">
                    {entry.botName || botNameOf(entry.botId)}
                  </span>
                  <span className="flex items-center gap-2">
                    {entry.message ? (
                      <span className="text-muted-foreground">{entry.message}</span>
                    ) : null}
                    <V2Tag
                      tone={
                        badge.variant === 'success'
                          ? 'ok'
                          : badge.variant === 'destructive'
                            ? 'danger'
                            : 'neutral'
                      }
                    >
                      {badge.label}
                    </V2Tag>
                  </span>
                </div>
              )
            })}
          </div>
        ) : null}
      </div>
    </V2Modal>
  )
}
