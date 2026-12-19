import { useEffect, useMemo, useState } from 'react'
import { Brain, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { setMemoryGlobalTakeover } from '@/runtime/memory-providers/memory-providers-client'
import type { Bot } from '../../../../../../shared/bot-types'
import type { MemoryV2Data } from './use-memory-v2-data'
import {
  DEFAULT_BOT_PAGE_SIZE,
  botProviderId,
  effectiveBankId,
  paginate
} from './memory-v2-helpers'
import { buildBankEntries, summarizeProjectBanks, type ProjectBankSummary } from './memory-v2-banks'
import { BotConnectDialog } from './BotConnectDialog'
import { TakeoverDialog } from './TakeoverDialog'
import {
  BotsHero,
  BotsPluginStrip,
  BotsScopeBanner,
  BotPager,
  providerForBot as providerForBotFromList,
  readinessWithServer,
  serverBlockers
} from './BotsPageParts'
import { BotRow } from './BotRow'
import { V2SectionHead } from './memory-v2-ui'

type FilterKey = 'all' | 'ready' | 'pending'

export function BotsPage({
  data,
  projectFilterKey,
  onClearProjectFilter,
  onOpenProjectsPage,
  onOpenPluginsPage,
  onOpenGlobalPage,
  onOpenBot,
  onChanged,
  connectSignal
}: {
  data: MemoryV2Data
  projectFilterKey: string | null
  onClearProjectFilter: () => void
  onOpenProjectsPage: () => void
  onOpenPluginsPage: () => void
  onOpenGlobalPage: () => void
  onOpenBot: (botId: string) => void
  onChanged: () => Promise<void>
  connectSignal?: number
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterKey>('all')
  const [pageSize, setPageSize] = useState<number>(DEFAULT_BOT_PAGE_SIZE)
  const [page, setPage] = useState(1)
  const [connectOpen, setConnectOpen] = useState(false)
  const [connectTargets, setConnectTargets] = useState<string[]>([])
  const [takeoverOpen, setTakeoverOpen] = useState(false)
  const takeover = data.takeoverState.takeover
  const takeoverActive = takeover?.active === true

  const serverReadyById = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const entry of takeover?.bots ?? []) {
      map.set(entry.botId, entry.ready)
    }
    return map
  }, [takeover])

  const botsWithStatus = useMemo(
    () =>
      data.bots.map((bot) => ({
        bot,
        ...readinessWithServer(bot, data.providers, data.provider, data.botSecrets, serverReadyById)
      })),
    [data.bots, data.provider, data.providers, data.botSecrets, serverReadyById]
  )
  const readyCount = botsWithStatus.filter((entry) => entry.ready).length
  const pendingEntries = botsWithStatus.filter((entry) => !entry.ready)
  const pluginUsable = Boolean(data.provider?.enabled)

  const projectKb = projectFilterKey
    ? data.projectKbs.find((kb) => kb.projectKey === projectFilterKey)
    : undefined
  const readinessMap = useMemo(
    () => new Map(botsWithStatus.map((entry) => [entry.bot.id, entry.ready])),
    [botsWithStatus]
  )

  const projectSummaryFor = (kb: { linkedBotIds: readonly string[] }): ProjectBankSummary =>
    summarizeProjectBanks(buildBankEntries(data.bots, data.provider, kb.linkedBotIds, readinessMap))

  const projectBotIds = useMemo(
    () =>
      new Set(
        projectKb
          ? summarizeProjectBanks(
              buildBankEntries(data.bots, data.provider, projectKb.linkedBotIds, readinessMap)
            ).linkedBotIds
          : []
      ),
    [projectKb, data.bots, data.provider, readinessMap]
  )

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return botsWithStatus.filter(({ bot, ready }) => {
      if (filter === 'ready' && !ready) {
        return false
      }
      if (filter === 'pending' && ready) {
        return false
      }
      if (projectFilterKey && !projectBotIds.has(bot.id)) {
        return false
      }
      if (!needle) {
        return true
      }
      const provider = providerForBotFromList(bot, data.providers, data.provider)
      const bankId = effectiveBankId(bot, provider?.descriptor.botConfigSchema ?? []).toLowerCase()
      return (
        (bot.name || bot.id).toLowerCase().includes(needle) ||
        bot.id.toLowerCase().includes(needle) ||
        bankId.includes(needle)
      )
    })
  }, [
    botsWithStatus,
    filter,
    projectBotIds,
    projectFilterKey,
    query,
    data.providers,
    data.provider
  ])

  const paged = paginate(filtered, page, pageSize)
  useEffect(() => {
    if (paged.page !== page) {
      setPage(paged.page)
    }
  }, [paged.page, page])
  useEffect(() => {
    setPage(1)
  }, [query, filter, projectFilterKey, pageSize, data.bots.length])

  const openConnect = (botIds: string[]): void => {
    const activeId = data.provider?.descriptor.id
    const eligible = botIds.filter((botId) => {
      const bot = data.bots.find((entry) => entry.id === botId)
      if (!bot) {
        return false
      }
      const bound = botProviderId(bot)
      return !activeId || !bound || bound === activeId
    })
    setConnectTargets(eligible)
    setConnectOpen(true)
  }

  useEffect(() => {
    if (!connectSignal) {
      return
    }
    setConnectTargets([])
    setConnectOpen(true)
  }, [connectSignal])

  const handleTakeover = async (enabled: boolean): Promise<boolean> => {
    try {
      await setMemoryGlobalTakeover(data.target, { enabled })
      await data.refreshAll()
      toast.success(
        enabled
          ? t('settings.memory.v2.takeoverEnabledToast', 'Enabled global takeover')
          : t('settings.memory.v2.takeoverDisabledToast', 'Restored per-bot configuration')
      )
      return true
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
      return false
    }
  }

  const linkedNamesFor = (bot: Bot): string[] =>
    data.projectKbs
      .filter((kb) => projectSummaryFor(kb).linkedBotIds.includes(bot.id))
      .map((kb) => kb.name)

  const heroDescription = takeoverActive
    ? t(
        'settings.memory.v2.heroTakeoverDesc',
        "New sessions use only each bot's external memory; native memory files stay local."
      )
    : !pluginUsable
      ? t(
          'settings.memory.v2.heroNoPluginDesc',
          'Install and enable a plugin that supports external memory to configure it per bot.'
        )
      : t(
          'settings.memory.v2.heroDesc',
          'Each bot can independently choose native memory, external memory, or both.'
        )

  const botsWithStatusForDialog = botsWithStatus.map(({ bot, ready }) => ({ bot, ready }))

  return (
    <div className="space-y-6">
      <BotsHero
        takeoverActive={takeoverActive}
        pluginUsable={pluginUsable}
        readyCount={readyCount}
        totalBots={data.bots.length}
        pendingCount={pendingEntries.length}
        heroDescription={heroDescription}
        onOpenPluginsPage={onOpenPluginsPage}
        onRestoreTakeover={() => setTakeoverOpen(true)}
        onConnectRemaining={() => openConnect(pendingEntries.map((entry) => entry.bot.id))}
        onEnableTakeover={() => setTakeoverOpen(true)}
        onOpenGlobalPage={onOpenGlobalPage}
      />

      <div>
        <V2SectionHead
          title={
            <span className="inline-flex items-center gap-2.5">
              {t('settings.memory.v2.botListTitle', 'Bots')}
              <span className="rounded-md bg-muted px-2 py-0.5 text-[12px] font-medium text-muted-foreground tabular-nums">
                {filtered.length}
              </span>
            </span>
          }
          action={
            <>
              <div className="relative w-[220px] @max-[650px]:w-[150px]">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t(
                    'settings.memory.v2.botSearchPlaceholder',
                    'Bot name or memory bank ID'
                  )}
                  aria-label={t(
                    'settings.memory.v2.botSearchAria',
                    'Search by bot name or memory bank ID'
                  )}
                  density="compact"
                  inset="leadingIcon"
                />
              </div>
              <Select value={filter} onValueChange={(value) => setFilter(value as FilterKey)}>
                <SelectTrigger
                  size="sm"
                  className="h-9 min-w-[112px]"
                  aria-label={t('settings.memory.v2.botFilterAria', 'Filter bots by status')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    {t('settings.memory.v2.filterAll', 'All statuses')}
                  </SelectItem>
                  <SelectItem value="ready">
                    {t('settings.memory.v2.filterReady', 'Ready')}
                  </SelectItem>
                  <SelectItem value="pending">
                    {t('settings.memory.v2.filterPending', 'Not ready')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </>
          }
        />

        {projectFilterKey ? (
          <BotsScopeBanner
            name={projectKb?.name ?? projectFilterKey}
            onBack={onOpenProjectsPage}
            onClear={onClearProjectFilter}
          />
        ) : null}

        <div className="overflow-hidden rounded-[13px] border border-border bg-card shadow-xs">
          <div className="hidden min-h-[41px] grid-cols-[minmax(170px,1.35fr)_minmax(124px,1fr)_minmax(118px,0.95fr)_minmax(112px,1fr)_auto] items-center gap-3 border-b border-border bg-muted/50 px-[22px] text-[12.5px] font-medium text-muted-foreground @min-[651px]:grid @max-[815px]:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)_minmax(0,0.95fr)_auto]">
            <span>{t('settings.memory.v2.colBot', 'Bot name')}</span>
            <span>{t('settings.memory.v2.colUsage', 'In use')}</span>
            <span>{t('settings.memory.v2.colExternal', 'External memory')}</span>
            <span className="@max-[815px]:hidden">
              {t('settings.memory.v2.colKb', 'Project knowledge')}
            </span>
            <span className="text-right">{t('settings.memory.v2.colActions', 'Actions')}</span>
          </div>

          {filtered.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
              <Brain className="size-7 text-muted-foreground/50" />
              <p className="text-[13.5px] text-muted-foreground">
                {t('settings.memory.v2.botsEmpty', 'No matching bots')}
              </p>
              {query || filter !== 'all' || projectFilterKey ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setQuery('')
                    setFilter('all')
                    onClearProjectFilter()
                  }}
                >
                  {t('settings.memory.v2.clearFilters', 'Clear filters')}
                </Button>
              ) : null}
            </div>
          ) : (
            paged.items.map(({ bot, ready, status }) => (
              <BotRow
                key={bot.id}
                bot={bot}
                ready={ready}
                status={status}
                providerName={
                  providerForBotFromList(bot, data.providers, data.provider)?.descriptor.name
                }
                names={linkedNamesFor(bot)}
                isMain={data.delegation?.delegateBotId === bot.id}
                projectKbsLoading={data.projectKbsLoading}
                projectKbsError={Boolean(data.projectKbsError)}
                blockers={serverBlockers(data.takeoverState.takeover, bot.id)}
                pluginUsable={pluginUsable}
                takeoverActive={takeoverActive}
                onOpenBot={onOpenBot}
                onConnect={(botId) => openConnect([botId])}
                onOpenProjectsPage={onOpenProjectsPage}
              />
            ))
          )}
        </div>

        {filtered.length > 0 ? (
          <BotPager
            total={filtered.length}
            page={paged.page}
            pages={paged.pages}
            start={paged.start}
            end={paged.end}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        ) : null}
      </div>

      <BotsPluginStrip
        provider={data.provider}
        onDiagnose={onOpenPluginsPage}
        onManage={onOpenPluginsPage}
      />

      <BotConnectDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        initialBotIds={connectTargets}
        data={data}
        onChanged={onChanged}
        onOpenBot={(botId) => {
          setConnectOpen(false)
          onOpenBot(botId)
        }}
      />

      <TakeoverDialog
        open={takeoverOpen}
        onOpenChange={setTakeoverOpen}
        data={data}
        botsWithStatus={botsWithStatusForDialog}
        onConfirm={handleTakeover}
        onOpenConnect={(ids) => {
          setTakeoverOpen(false)
          openConnect(ids)
        }}
        onOpenPlugins={onOpenPluginsPage}
      />
    </div>
  )
}
