import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../../shared/bot-types'
import type { MemoryV2Data } from './use-memory-v2-data'
import { V2Info, V2Modal, V2Tag } from './memory-v2-ui'

export function TakeoverDialog({
  open,
  onOpenChange,
  data,
  botsWithStatus,
  onConfirm,
  onOpenConnect,
  onOpenPlugins
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  data: MemoryV2Data
  botsWithStatus: readonly { bot: Bot; ready: boolean }[]
  onConfirm: (enabled: boolean) => Promise<boolean>
  onOpenConnect: (botIds: string[]) => void
  onOpenPlugins: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const takeover = data.takeoverState.takeover
  const active = takeover?.active === true
  const pending = botsWithStatus.filter((entry) => !entry.ready)
  const canEnable = takeover?.canEnable === true
  const serverBots = takeover?.bots ?? []

  useEffect(() => {
    if (!open) {
      return
    }
    setConsent(false)
    setError(null)
  }, [open])

  const blockerLabel = (blocker: string): string => {
    const colon = blocker.indexOf(':')
    const prefix = colon !== -1 ? blocker.slice(0, colon) : blocker
    const key = colon !== -1 ? blocker.slice(colon + 1) : ''
    switch (prefix) {
      case 'not_authorized':
        return t('settings.memory.blocker.notAuthorized', 'Not authorized')
      case 'provider_not_installed':
        return t('settings.memory.blocker.providerNotInstalled', 'Memory plugin not installed')
      case 'provider_disabled':
        return t('settings.memory.blocker.providerDisabled', 'Memory plugin disabled')
      case 'missing_recall':
        return t('settings.memory.blocker.missingRecall', 'Plugin does not support recall')
      case 'missing_write':
        return t('settings.memory.blocker.missingWrite', 'Plugin does not support write')
      case 'missing_session_mcp':
        return t('settings.memory.blocker.missingSessionMcp', 'Session MCP is unavailable')
      case 'missing_admin_secret':
        return t('settings.memory.blocker.missingAdminSecret', 'Missing admin secret: {{key}}', {
          key
        })
      case 'missing_admin_config':
        return t('settings.memory.blocker.missingAdminConfig', 'Missing admin config: {{key}}', {
          key
        })
      case 'missing_bot_secret':
        return t('settings.memory.blocker.missingBotSecret', 'Missing bot secret: {{key}}', {
          key
        })
      case 'missing_bot_config':
        return t('settings.memory.blocker.missingBotConfig', 'Missing bot config: {{key}}', {
          key
        })
      case 'migration_incomplete':
        return t('settings.memory.blocker.migrationIncomplete', 'Migration is incomplete')
      default:
        return blocker
    }
  }

  const close = (): void => {
    if (busy) {
      return
    }
    onOpenChange(false)
  }

  if (active) {
    return (
      <V2Modal
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            close()
          } else {
            onOpenChange(next)
          }
        }}
        title={t('settings.memory.v2.restoreTakeoverTitle', 'Restore per-bot configuration?')}
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={close}>
              {t('settings.memory.cancelAction', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="theme-accent"
              size="sm"
              disabled={busy}
              onClick={() => {
                void (async () => {
                  setBusy(true)
                  setError(null)
                  const ok = await onConfirm(false)
                  setBusy(false)
                  if (ok) {
                    onOpenChange(false)
                  } else {
                    setError(
                      t(
                        'settings.memory.v2.takeoverFailed',
                        'Operation failed. Check the message and try again.'
                      )
                    )
                  }
                })()
              }}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.memory.v2.restoreIndependentAction', 'Restore per-bot config')}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-5 text-muted-foreground">
          {t(
            'settings.memory.v2.restoreTakeoverBody',
            "New sessions will again use each bot's native memory switches from before takeover. External memory and existing data stay unchanged."
          )}
        </p>
        {error ? (
          <p role="alert" className="mt-3 text-[12.5px] text-destructive">
            {error}
          </p>
        ) : null}
      </V2Modal>
    )
  }

  if (!canEnable) {
    const providerUsable = Boolean(data.provider?.enabled)
    return (
      <V2Modal
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            close()
          } else {
            onOpenChange(next)
          }
        }}
        title={t('settings.memory.v2.takeoverConditionsTitle', 'Global takeover requirements')}
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={close}>
              {t('settings.memory.v2.closeAction', 'Close')}
            </Button>
            {pending.length > 0 && providerUsable ? (
              <Button
                type="button"
                variant="theme-accent"
                size="sm"
                onClick={() => onOpenConnect(pending.map((entry) => entry.bot.id))}
              >
                {t('settings.memory.v2.connectNotReadyAction', 'Connect not-ready bots')}
              </Button>
            ) : (
              <Button type="button" variant="theme-accent" size="sm" onClick={onOpenPlugins}>
                {t('settings.memory.v2.goPluginManagementAction', 'Go to plugin management')}
              </Button>
            )}
          </>
        }
      >
        <div className="space-y-3.5">
          {botsWithStatus.length === 0 ? (
            <V2Info>{t('settings.memory.blocker.noBots', 'No bots on this host yet')}</V2Info>
          ) : (
            <div className="overflow-hidden rounded-[10px] border border-border">
              {botsWithStatus.map(({ bot, ready }, index) => {
                const serverEntry = serverBots.find((entry) => entry.botId === bot.id)
                const blockers = serverEntry?.blockers ?? []
                return (
                  <div
                    key={bot.id}
                    className={`flex items-start justify-between gap-3 px-3.5 py-2.5 ${
                      index > 0 ? 'border-t border-border' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-foreground">
                        {bot.name || bot.id}
                      </p>
                      {!ready && blockers.length > 0 ? (
                        <p className="mt-0.5 break-words text-[12px] leading-4 text-muted-foreground">
                          {blockers.map(blockerLabel).join('；')}
                        </p>
                      ) : null}
                    </div>
                    <V2Tag tone={ready ? 'ok' : 'wait'}>
                      {ready
                        ? t('settings.memory.takeoverBotReady', 'Ready')
                        : t('settings.memory.takeoverBotNotReady', 'Not ready')}
                    </V2Tag>
                  </div>
                )
              })}
            </div>
          )}
          {data.takeoverState.error ? (
            <p role="alert" className="text-[12.5px] text-destructive">
              {data.takeoverState.error}
            </p>
          ) : null}
          <V2Info>
            {t(
              'settings.memory.v2.takeoverConditionsInfo',
              'No need to migrate native memory first. Bots can still be configured individually after connecting.'
            )}
          </V2Info>
        </div>
      </V2Modal>
    )
  }

  return (
    <V2Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          close()
        } else {
          onOpenChange(next)
        }
      }}
      busy={busy}
      title={t('settings.memory.v2.enableTakeoverTitle', 'Enable global takeover')}
      footer={
        <>
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={close}>
            {t('settings.memory.cancelAction', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="theme-accent"
            size="sm"
            disabled={busy || !consent}
            onClick={() => {
              void (async () => {
                setBusy(true)
                setError(null)
                const ok = await onConfirm(true)
                setBusy(false)
                if (ok) {
                  onOpenChange(false)
                } else {
                  setError(
                    t(
                      'settings.memory.v2.takeoverFailed',
                      'Operation failed. Check the message and try again.'
                    )
                  )
                }
              })()
            }}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('settings.memory.v2.confirmEnableTakeoverAction', 'Enable takeover')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <V2Info tone="warn">
          {t(
            'settings.memory.v2.takeoverWarnBody',
            'After switching, only external memory is used; reading, writing, and organizing native memory stops. Original files stay local; SOUL and normal workflows are unchanged.'
          )}
        </V2Info>
        <label className="flex cursor-pointer items-start gap-2.5 text-[13px] leading-5 text-foreground">
          <Checkbox
            checked={consent}
            disabled={busy}
            onCheckedChange={(next) => setConsent(next === true)}
            className="mt-0.5"
          />
          <span>
            {t(
              'settings.memory.v2.takeoverConsent',
              'I confirm switching all bots to their external memory without migrating native files this time.'
            )}
          </span>
        </label>
        {error ? (
          <p role="alert" className="text-[12.5px] text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </V2Modal>
  )
}
