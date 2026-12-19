import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { Settings2 } from 'lucide-react'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotMemoryStatus } from './memory-v2-helpers'
import { botUsageMode } from './memory-v2-helpers'
import { V2RoleTag, V2StatusDot, V2Tag } from './memory-v2-ui'

export function BotRow({
  bot,
  ready,
  status,
  providerName,
  names,
  isMain,
  projectKbsLoading,
  projectKbsError,
  blockers,
  pluginUsable,
  takeoverActive,
  onOpenBot,
  onConnect,
  onOpenProjectsPage
}: {
  bot: Bot
  ready: boolean
  status: BotMemoryStatus
  providerName?: string
  names: string[]
  isMain: boolean
  projectKbsLoading: boolean
  projectKbsError: boolean
  blockers: string[]
  pluginUsable: boolean
  takeoverActive: boolean
  onOpenBot: (botId: string) => void
  onConnect: (botId: string) => void
  onOpenProjectsPage: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const usage = botUsageMode(bot, takeoverActive)
  const isPending = !ready && pluginUsable
  const statusLabel =
    status === 'ready'
      ? t('settings.memory.v2.statusReady', 'Ready')
      : status === 'pluginDisabled'
        ? t('settings.memory.v2.statusPluginDisabled', 'Plugin disabled')
        : status === 'needsAuth'
          ? t('settings.memory.v2.statusNeedsAuth', 'Needs authorization')
          : t('settings.memory.v2.statusOff', 'Off')
  const statusTone = status === 'ready' ? 'ok' : status === 'needsAuth' ? 'wait' : 'muted'
  const usageLabel =
    usage === 'both'
      ? t('settings.memory.v2.usageBoth', 'Native + external')
      : usage === 'native'
        ? t('settings.memory.v2.usageNative', 'Native memory')
        : usage === 'external'
          ? (providerName ?? t('settings.memory.v2.usageExternal', 'External memory'))
          : t('settings.memory.v2.usageOff', 'Off')
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onOpenBot(bot.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpenBot(bot.id)
        }
      }}
      className="grid min-h-[78px] cursor-pointer grid-cols-[minmax(170px,1.35fr)_minmax(124px,1fr)_minmax(118px,0.95fr)_minmax(112px,1fr)_auto] items-center gap-3 border-b border-border px-[22px] text-[13.5px] outline-none transition-colors last:border-b-0 hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/40 @max-[815px]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_minmax(0,0.95fr)_auto] @max-[650px]:relative @max-[650px]:grid-cols-[minmax(0,1fr)_auto] @max-[650px]:gap-x-3 @max-[650px]:gap-y-1 @max-[650px]:py-3.5 @max-[650px]:pr-3.5 @max-[650px]:pl-[66px]"
    >
      <div className="flex min-w-0 items-center gap-2.5 @max-[650px]:relative @max-[650px]:col-start-1 @max-[650px]:row-start-1">
        <span className="@max-[650px]:absolute @max-[650px]:top-1/2 @max-[650px]:-left-[51px] @max-[650px]:-translate-y-1/2">
          <BotAvatar bot={bot} className="size-[38px] shrink-0 rounded-[13px]" />
        </span>
        <span className="truncate text-[14px] font-medium text-foreground">
          {bot.name || bot.id}
        </span>
        {isMain ? (
          <V2Tag tone="brand">{t('settings.memory.v2.mainBotTag', 'Main bot')}</V2Tag>
        ) : null}
        {bot.paused ? <V2RoleTag>{t('settings.memory.v2.pausedTag', 'Paused')}</V2RoleTag> : null}
      </div>

      <div className="min-w-0 truncate text-[13px] text-muted-foreground @max-[650px]:col-start-1 @max-[650px]:row-start-2">
        <span className="inline-flex items-center gap-1.5">
          <Settings2 className="size-3.5 shrink-0 opacity-70" />
          {usageLabel}
        </span>
      </div>

      <div
        className="min-w-0 truncate text-[13px] @max-[650px]:col-start-2 @max-[650px]:row-start-2 @max-[650px]:justify-self-end"
        title={blockers.join(', ') || undefined}
      >
        <span className="inline-flex items-center gap-1.5">
          <V2StatusDot tone={statusTone} />
          <span
            className={
              statusTone === 'ok'
                ? 'text-status-success'
                : statusTone === 'wait'
                  ? 'text-status-warning-text'
                  : 'text-muted-foreground'
            }
          >
            {statusLabel}
          </span>
        </span>
      </div>

      <div className="min-w-0 truncate text-[13px] text-muted-foreground @max-[815px]:hidden">
        {projectKbsLoading ? (
          '…'
        ) : projectKbsError ? (
          '—'
        ) : names.length > 0 ? (
          <button
            type="button"
            className="truncate text-left text-[13px] text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
            onClick={(event) => {
              event.stopPropagation()
              onOpenProjectsPage()
            }}
            title={names.join('、')}
          >
            {names.slice(0, 2).join('、')}
            {names.length > 2 ? ` +${names.length - 2}` : ''}
          </button>
        ) : (
          t('settings.memory.v2.notLinked', 'Not linked')
        )}
      </div>

      <div className="flex items-center justify-end gap-3 @max-[650px]:col-span-2 @max-[650px]:row-start-3">
        {isPending ? (
          <Button
            type="button"
            variant="link"
            size="xs"
            onClick={(event) => {
              event.stopPropagation()
              onConnect(bot.id)
            }}
          >
            {t('settings.memory.v2.connectAction', 'Connect')}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="xs"

          onClick={(event) => {
            event.stopPropagation()
            onOpenBot(bot.id)
          }}
        >
          {t('settings.memory.v2.configureAction', 'Configure')}
        </Button>
      </div>
    </div>
  )
}
