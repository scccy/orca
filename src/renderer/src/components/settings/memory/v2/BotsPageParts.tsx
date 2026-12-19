import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { BookOpen, ChevronLeft, ChevronRight, X } from 'lucide-react'
import type { Bot } from '../../../../../../shared/bot-types'
import type { MemoryProviderGlobalTakeoverStatus } from '../../../../../../shared/memory-providers'
import type { BotMemoryStatus } from './memory-v2-helpers'
import { MemoryPluginLogo } from './memory-v2-arts'
import type { PublicMemoryProviderInfo } from '../../../../../../shared/memory-providers'
import { botProviderId, botReadiness } from './memory-v2-helpers'
import { BOT_PAGE_SIZES } from './memory-v2-helpers'
import { MemoryHeroArt } from './memory-v2-arts'

export function BotsHero({
  takeoverActive,
  pluginUsable,
  readyCount,
  totalBots,
  pendingCount,
  heroDescription,
  onOpenPluginsPage,
  onRestoreTakeover,
  onConnectRemaining,
  onEnableTakeover,
  onOpenGlobalPage
}: {
  takeoverActive: boolean
  pluginUsable: boolean
  readyCount: number
  totalBots: number
  pendingCount: number
  heroDescription: string
  onOpenPluginsPage: () => void
  onRestoreTakeover: () => void
  onConnectRemaining: () => void
  onEnableTakeover: () => void
  onOpenGlobalPage: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="v2-hero relative isolate overflow-hidden rounded-2xl border px-6 py-6 @max-[650px]:px-5">
      <MemoryHeroArt />
      <div className="relative z-10 max-w-[62%] @max-[650px]:max-w-[72%] @max-[535px]:max-w-full">
        <h2 className="text-[21px] leading-7 font-semibold tracking-[-0.01em] text-foreground">
          {takeoverActive
            ? t('settings.memory.v2.heroTakeoverTitle', 'External memory is in global takeover')
            : t('settings.memory.v2.heroTitle', 'Configure per bot')}
        </h2>
        <p className="mt-2 max-w-[430px] text-[13.5px] leading-5 text-muted-foreground @max-[650px]:max-w-[265px] @max-[405px]:max-w-[185px]">
          {heroDescription}
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
          <span className="text-[13px] text-muted-foreground">
            <strong className="v2-accent-ink mr-1 text-[15px] font-semibold tabular-nums">
              {readyCount} / {totalBots}
            </strong>
            {t('settings.memory.v2.botsReady', 'bots ready')}
          </span>
          {!pluginUsable ? (
            <Button type="button" variant="theme-accent" size="sm" onClick={onOpenPluginsPage}>
              {t('settings.memory.v2.enablePluginAction', 'Enable memory plugin')}
            </Button>
          ) : takeoverActive ? (
            <Button type="button" variant="theme-accent" size="sm" onClick={onRestoreTakeover}>
              {t('settings.memory.v2.restoreIndependentAction', 'Restore per-bot config')}
            </Button>
          ) : pendingCount > 0 ? (
            <Button type="button" variant="theme-accent" size="sm" onClick={onConnectRemaining}>
              <span className="tabular-nums">
                {t('settings.memory.v2.connectRemainingAction', 'Connect remaining bots')}
              </span>
              <span className="tabular-nums">({pendingCount})</span>
            </Button>
          ) : (
            <Button
              type="button"
              variant="theme-accent"
              size="sm"
              disabled={totalBots === 0}
              onClick={onEnableTakeover}
            >
              {t('settings.memory.v2.enableTakeoverAction', 'Enable global takeover')}
            </Button>
          )}
          <Button type="button" variant="theme-accent-link" size="xs" onClick={onOpenGlobalPage}>
            {t('settings.memory.v2.openGlobalLink', 'Global settings')}
          </Button>
        </div>
      </div>
    </section>
  )
}

export function BotPager({
  total,
  page,
  pages,
  start,
  end,
  pageSize,
  onPageChange,
  onPageSizeChange
}: {
  total: number
  page: number
  pages: number
  start: number
  end: number
  pageSize: number
  onPageChange: (page: number) => void
  onPageSizeChange: (size: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-[12.5px] text-muted-foreground tabular-nums">
      <span>
        {start + 1}–{end} / {t('settings.memory.v2.totalBots', '{{count}} bots', { count: total })}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <Select value={String(pageSize)} onValueChange={(value) => onPageSizeChange(Number(value))}>
          <SelectTrigger
            size="sm"
            className="min-w-[96px]"
            aria-label={t('settings.memory.v2.pageSizeAria', 'Rows per page')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BOT_PAGE_SIZES.map((size) => (
              <SelectItem key={size} value={String(size)}>
                {size} / {t('settings.memory.v2.pageUnit', 'page')}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={page <= 1}
          aria-label={t('settings.memory.v2.prevPage', 'Previous page')}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          <ChevronLeft className="size-3.5" />
        </Button>
        {Array.from({ length: pages }, (_, index) => index + 1).map((number) => (
          <button
            key={number}
            type="button"
            aria-current={number === page ? 'page' : undefined}
            onClick={() => onPageChange(number)}
            className={`h-[29px] min-w-[29px] rounded-[7px] px-1.5 text-[12.5px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
              number === page
                ? 'bg-ai-action-accent/12 v2-accent-ink'
                : 'text-muted-foreground hover:bg-accent'
            }`}
          >
            {number}
          </button>
        ))}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={page >= pages}
          aria-label={t('settings.memory.v2.nextPage', 'Next page')}
          onClick={() => onPageChange(Math.min(pages, page + 1))}
        >
          <ChevronRight className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}

export function serverBlockers(
  takeover: MemoryProviderGlobalTakeoverStatus | null | undefined,
  botId: string
): string[] {
  return takeover?.bots.find((entry) => entry.botId === botId)?.blockers ?? []
}

export function providerForBot(
  bot: Bot,
  providers: PublicMemoryProviderInfo[],
  fallback: PublicMemoryProviderInfo | undefined
): PublicMemoryProviderInfo | undefined {
  const providerId = botProviderId(bot) ?? fallback?.descriptor.id
  return providers.find((entry) => entry.descriptor.id === providerId) ?? fallback
}

export function readinessWithServer(
  bot: Bot,
  providers: PublicMemoryProviderInfo[],
  fallback: PublicMemoryProviderInfo | undefined,
  botSecrets: Record<string, Record<string, boolean>>,
  serverReadyById: Map<string, boolean>
): { ready: boolean; status: BotMemoryStatus } {
  const local = botReadiness(bot, providerForBot(bot, providers, fallback), botSecrets[bot.id])
  const server = serverReadyById.get(bot.id)
  if (server === undefined) {
    return { ready: local.ready, status: local.status }
  }
  if (local.status === 'off' || local.status === 'pluginDisabled') {
    return { ready: false, status: local.status }
  }
  return {
    ready: server,
    status: server ? 'ready' : local.status === 'ready' ? 'needsAuth' : local.status
  }
}

export function BotsScopeBanner({
  name,
  onBack,
  onClear
}: {
  name: string
  onBack: () => void
  onClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border bg-muted/40 px-4 py-2.5 text-[12.5px] text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        <BookOpen className="size-3.5" />
        {t('settings.memory.v2.scopeFilterBanner', 'Bots linked to "{{name}}"', { name })}
      </span>
      <div className="flex items-center gap-2">
        <Button type="button" variant="theme-accent-link" size="xs" onClick={onBack}>
          {t('settings.memory.v2.backToKb', 'Back to knowledge base')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('settings.memory.v2.clearScopeFilter', 'Clear project filter')}
          onClick={onClear}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}

export function BotsPluginStrip({
  provider,
  onDiagnose,
  onManage
}: {
  provider: PublicMemoryProviderInfo | undefined
  onDiagnose: () => void
  onManage: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[13px] border border-border bg-card px-4 py-3">
      <MemoryPluginLogo size={30} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-medium text-foreground">
          {provider?.descriptor.name ??
            t('settings.memory.v2.noPluginName', 'No memory plugin installed')}
        </p>
        <p className="truncate text-[12px] text-muted-foreground">
          {provider
            ? `v${provider.descriptor.version} · ${
                provider.enabled
                  ? t('settings.memory.pluginEnabled', 'Enabled')
                  : t('settings.memory.pluginDisabled', 'Disabled')
              }`
            : t(
                'settings.memory.v2.noPluginSub',
                'Install and enable a memory plugin to configure external memory.'
              )}
        </p>
      </div>
      <Button type="button" variant="outline" size="xs" disabled={!provider} onClick={onDiagnose}>
        {t('settings.memory.diagnoseAction', 'Diagnose')}
      </Button>
      <Button type="button" variant="outline" size="xs" onClick={onManage}>
        {t('settings.memory.v2.managePlugins', 'Manage plugins')}
      </Button>
    </div>
  )
}
