import { useState } from 'react'
import { BookOpen, Brain, Puzzle, Settings } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getMemoryPaneSearchEntries } from '../memory-search'
import { useMemoryV2Data } from './use-memory-v2-data'
import { BotsPage } from './BotsPage'
import { ProjectKnowledgePage } from './ProjectKnowledgePage'
import { PluginsPage } from './PluginsPage'
import { GlobalPage } from './GlobalPage'
import { BotMemoryDrawer } from './BotMemoryDrawer'
import './memory-v2-theme.css'

type V2PageKey = 'bots' | 'projects' | 'plugins' | 'global'

export function MemorySettingsV2Pane({
  target
}: {
  target: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const searchEntries = getMemoryPaneSearchEntries(t)
  const data = useMemoryV2Data(target)
  const [page, setPage] = useState<V2PageKey>('projects')
  const [projectFilterKey, setProjectFilterKey] = useState<string | null>(null)
  const [botDrawerId, setBotDrawerId] = useState<string | null>(null)
  const [connectSignal, setConnectSignal] = useState(0)

  const drawerBot = botDrawerId ? data.bots.find((bot) => bot.id === botDrawerId) : undefined
  const takeoverActive = data.takeoverState.takeover?.active === true

  const pages: {
    key: V2PageKey
    label: string
    icon: React.ReactNode
  }[] = [
    {
      key: 'bots',
      label: t('settings.memory.v2.navBots', 'Bot memory'),
      icon: <Brain className="size-4" aria-hidden="true" />
    },
    {
      key: 'projects',
      label: t('settings.memory.v2.navProjects', 'Project knowledge'),
      icon: <BookOpen className="size-4" aria-hidden="true" />
    },
    {
      key: 'plugins',
      label: t('settings.memory.v2.navPlugins', 'Memory plugins'),
      icon: <Puzzle className="size-4" aria-hidden="true" />
    },
    {
      key: 'global',
      label: t('settings.memory.v2.navGlobal', 'Global settings'),
      icon: <Settings className="size-4" aria-hidden="true" />
    }
  ]

  const openBotsPage = (openConnect?: boolean): void => {
    setProjectFilterKey(null)
    if (openConnect) {
      setConnectSignal((current) => current + 1)
    }
    setPage('bots')
  }

  return (
    <SearchableSetting
      title={searchEntries[0].title}
      description={searchEntries[0].description}
      keywords={searchEntries[0].keywords}
      forceVisible
      className="@container max-w-[1096px] v2-memory"
    >
      <div className="space-y-5">
        <header>
          <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.015em] text-foreground @max-[650px]:text-[24px]">
            {t('settings.memory.v2.paneTitle', 'Memory')}
          </h1>
          <nav
            className="mt-4 flex items-end gap-8 border-b border-border @max-[815px]:gap-6 @max-[650px]:mt-3 @max-[650px]:justify-between @max-[650px]:gap-1"
            aria-label={t('settings.memory.v2.paneTitle', 'Memory')}
          >
            {pages.map((item) => {
              const active = page === item.key
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  data-testid={`v2-nav-${item.key}`}
                  onClick={() => setPage(item.key)}
                  className={`relative -mb-px flex h-[46px] items-center gap-2 whitespace-nowrap border-b-[2.5px] px-0.5 text-[14px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background @max-[650px]:h-[42px] @max-[650px]:text-[13px] ${
                    active
                      ? 'v2-accent-ink border-ai-action-accent font-semibold'
                      : 'border-transparent text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <span className="inline-flex @max-[535px]:hidden">{item.icon}</span>
                  {item.label}
                </button>
              )
            })}
          </nav>
        </header>

        <div key={page} className="min-w-0">
          {page === 'projects' ? (
            <ProjectKnowledgePage
              data={data}
              onOpenPluginsPage={() => setPage('plugins')}
              onOpenBotsPage={(projectKey) => {
                setProjectFilterKey(projectKey)
                setPage('bots')
              }}
            />
          ) : null}
          {page === 'bots' ? (
            <BotsPage
              data={data}
              projectFilterKey={projectFilterKey}
              onClearProjectFilter={() => setProjectFilterKey(null)}
              onOpenProjectsPage={() => setPage('projects')}
              onOpenPluginsPage={() => setPage('plugins')}
              onOpenGlobalPage={() => setPage('global')}
              onOpenBot={(botId) => setBotDrawerId(botId)}
              onChanged={data.refreshAll}
              connectSignal={connectSignal}
            />
          ) : null}
          {page === 'plugins' ? <PluginsPage data={data} onOpenBotsPage={openBotsPage} /> : null}
          {page === 'global' ? (
            <GlobalPage data={data} onOpenPluginsPage={() => setPage('plugins')} />
          ) : null}
        </div>
      </div>

      {drawerBot ? (
        <BotMemoryDrawer
          key={drawerBot.id}
          open
          target={data.target}
          bot={drawerBot}
          providers={data.providers}
          enabledProviders={data.enabledProviders}
          activeProvider={data.provider}
          hostBots={data.bots}
          prBots={data.prBots}
          projectKbs={data.projectKbs}
          botSecretConfigured={data.botSecrets[drawerBot.id]}
          takeoverActive={takeoverActive}
          onClose={() => setBotDrawerId(null)}
          onSaved={async () => {
            await data.refreshAll()
            refreshBotHost(data.hostId)
          }}
          onOpenPlugins={() => {
            setBotDrawerId(null)
            setPage('plugins')
          }}
        />
      ) : null}
    </SearchableSetting>
  )
}
