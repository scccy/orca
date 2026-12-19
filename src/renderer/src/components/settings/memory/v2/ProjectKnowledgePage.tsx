import { useMemo, useState } from 'react'
import { Loader2, Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { SharedKnowledgeProjectKbInfo } from '../../../../../../shared/memory-providers'
import type { MemoryV2Data } from './use-memory-v2-data'
import { bankOwnerSummary, botReadiness, projectStatus } from './memory-v2-helpers'
import { buildBankEntries, summarizeProjectBanks } from './memory-v2-banks'
import { V2Info, V2SectionHead } from './memory-v2-ui'
import { ProjectCard } from './ProjectCard'
import { ProjectEmptyHero } from './ProjectEmptyHero'
import { BankPickerDialog } from './BankPickerDialog'
import { CreateKbDialog } from './CreateKbDialog'
import { ManagerPickerDialog } from './ManagerPickerDialog'
import { SyncProjectDialog } from './SyncProjectDialog'

type ProjectFlow =
  | { kind: 'create' }
  | { kind: 'banks'; projectKey: string }
  | { kind: 'managers'; projectKey: string }
  | null

export function ProjectKnowledgePage({
  data,
  onOpenPluginsPage,
  onOpenBotsPage
}: {
  data: MemoryV2Data
  onOpenPluginsPage: () => void
  onOpenBotsPage: (projectFilterKey: string | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const allRepos = useAppStoreKey('repos')
  const scopedRepos = useMemo(
    () => allRepos.filter((repo) => getRepoExecutionHostId(repo) === data.hostId),
    [allRepos, data.hostId]
  )
  const [flow, setFlow] = useState<ProjectFlow>(null)
  const [syncTarget, setSyncTarget] = useState<SharedKnowledgeProjectKbInfo | null>(null)

  const provider = data.provider
  const providerUsable = Boolean(
    provider?.enabled && provider.descriptor.capabilities.sharedKnowledgeBase
  )
  const providersLoading = data.providersLoading && data.providers.length === 0
  const providersError = data.providersError && data.providers.length === 0

  const botById = useMemo(() => new Map(data.bots.map((bot) => [bot.id, bot])), [data.bots])
  const botName = (botId: string, fallback?: string): string =>
    botById.get(botId)?.name || fallback || botId

  const summaryFor = (kb: SharedKnowledgeProjectKbInfo) =>
    summarizeProjectBanks(buildBankEntries(data.bots, provider, kb.linkedBotIds, readinessByBot))

  const serverReadyById = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const entry of data.takeoverState.takeover?.bots ?? []) {
      map.set(entry.botId, entry.ready)
    }
    return map
  }, [data.takeoverState.takeover])

  const readinessByBot = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const bot of data.bots) {
      const botProvider =
        data.providers.find((entry) => entry.descriptor.id === bot.externalMemory?.providerId) ??
        provider
      const local = botReadiness(bot, botProvider, data.botSecrets[bot.id])
      if (local.status === 'off' || local.status === 'pluginDisabled') {
        map.set(bot.id, false)
        continue
      }
      map.set(bot.id, serverReadyById.get(bot.id) ?? local.ready)
    }
    return map
  }, [data.botSecrets, data.bots, data.providers, provider, serverReadyById])

  const managersFor = (projectKey: string) =>
    data.prBots.filter((entry) => entry.projectKey === projectKey)

  const openFlow = (next: ProjectFlow): void => setFlow(next)

  const providerPicker =
    data.kbProviders.length > 1 ? (
      <div className="flex items-center justify-end gap-2">
        <span className="text-[12px] text-muted-foreground">
          {t('settings.memory.kbProviderLabel', 'Knowledge base provider')}
        </span>
        <Select
          value={data.selectedProviderId ?? undefined}
          onValueChange={(value) => data.setSelectedProviderId(value)}
        >
          <SelectTrigger size="sm" className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {data.kbProviders.map((entry) => (
              <SelectItem key={entry.descriptor.id} value={entry.descriptor.id}>
                {entry.descriptor.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    ) : null

  const createButton = (
    <Button
      type="button"
      variant="theme-accent"
      size="sm"
      disabled={!providerUsable}
      data-testid="v2-project-create"
      onClick={() => openFlow({ kind: 'create' })}
    >
      <Plus className="size-4" />
      {t('settings.memory.v2.createKbAction', 'Create shared knowledge base')}
    </Button>
  )

  const pluginWarning =
    !providerUsable && !providersLoading && !providersError ? (
      <V2Info tone="warn" className="flex flex-wrap items-center justify-between gap-2">
        <span>
          {provider
            ? t(
                'settings.memory.v2.kbProviderDisabledNamed',
                '{{name}} is disabled. Enable it to continue configuring.',
                { name: provider.descriptor.name }
              )
            : t(
                'settings.memory.v2.noKbProvider',
                'No shared knowledge base plugin is available. Enable a plugin that supports shared knowledge bases in Memory plugins first.'
              )}
        </span>
        <Button type="button" variant="theme-accent-link" size="sm" onClick={onOpenPluginsPage}>
          {t('settings.memory.v2.managePluginsAction', 'Manage plugins')}
        </Button>
      </V2Info>
    ) : null

  if (providersLoading) {
    return (
      <div className="flex items-center gap-2 py-10 text-[13px] text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t('settings.memory.loadingProviders', 'Loading memory plugins…')}
      </div>
    )
  }

  if (providersError) {
    return (
      <div className="space-y-3 py-6">
        <V2Info tone="warn" className="flex flex-wrap items-center justify-between gap-2">
          <span role="alert">{data.providersError}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void data.refreshAll()}>
            <RefreshCw className="size-3.5" />
            {t('settings.memory.refresh', 'Refresh')}
          </Button>
        </V2Info>
      </div>
    )
  }

  const listLoading = data.projectKbsLoading && data.projectKbs.length === 0
  const listError = data.projectKbsError

  return (
    <div className="space-y-4">
      {providerPicker}
      {listLoading ? (
        <>
          {pluginWarning}
          <div className="flex items-center gap-2 py-10 text-[13px] text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('settings.memory.v2.loadingProjects', 'Loading project knowledge bases…')}
          </div>
        </>
      ) : listError && data.projectKbs.length === 0 ? (
        <>
          {pluginWarning}
          <V2Info tone="warn" className="flex flex-wrap items-center justify-between gap-2">
            <span role="alert" className="break-all">
              {listError}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="v2-projects-retry"
              onClick={() => void data.refreshAll()}
            >
              <RefreshCw className="size-3.5" />
              {t('settings.memory.v2.retryAction', 'Retry')}
            </Button>
          </V2Info>
        </>
      ) : data.projectKbs.length === 0 ? (
        <>
          {pluginWarning}
          <ProjectEmptyHero
            providerUsable={providerUsable}
            onCreate={() => openFlow({ kind: 'create' })}
          />
        </>
      ) : (
        <>
          {pluginWarning}
          {listError ? (
            <V2Info tone="warn" className="flex flex-wrap items-center justify-between gap-2">
              <span role="alert" className="break-all">
                {listError}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void data.refreshAll()}
              >
                <RefreshCw className="size-3.5" />
                {t('settings.memory.v2.retryAction', 'Retry')}
              </Button>
            </V2Info>
          ) : null}
          {data.prBotsError ? (
            <V2Info tone="warn" className="flex flex-wrap items-center justify-between gap-2">
              <span role="alert" className="break-all">
                {t(
                  'settings.memory.v2.prBotsReadFailed',
                  'Failed to read PRBot authorizations: {{reason}}',
                  {
                    reason: data.prBotsError
                  }
                )}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void data.refreshPrBots()}
              >
                <RefreshCw className="size-3.5" />
                {t('settings.memory.v2.retryAction', 'Retry')}
              </Button>
            </V2Info>
          ) : null}
          <V2SectionHead
            title={t('settings.memory.v2.projectsSectionTitle', 'Shared project knowledge bases')}
            subtitle={t(
              'settings.memory.v2.projectsSectionSubtitle',
              'Configure read-only links and management permissions per project.'
            )}
            action={createButton}
          />
          <div>
            {data.projectKbs.map((kb) => {
              const managers = managersFor(kb.projectKey)
              const summary = summaryFor(kb)
              return (
                <ProjectCard
                  key={kb.projectKey}
                  kb={kb}
                  status={projectStatus(kb, managers)}
                  summary={bankOwnerSummary(summary.ownerNames)}
                  bankCount={summary.linkedBankCount}
                  hasLinks={summary.linkedBotIds.length > 0}
                  unavailable={summary.unavailableCount}
                  managerNames={managers.map((entry) => botName(entry.botId, entry.botName))}
                  providerUsable={providerUsable}
                  syncing={false}
                  onSync={() => setSyncTarget(kb)}
                  onOpenBanks={() => openFlow({ kind: 'banks', projectKey: kb.projectKey })}
                  onOpenManagers={() => openFlow({ kind: 'managers', projectKey: kb.projectKey })}
                  onOpenBotsPage={() => onOpenBotsPage(kb.projectKey)}
                />
              )
            })}
          </div>
        </>
      )}

      {flow?.kind === 'create' ? (
        <CreateKbDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setFlow(null)
            }
          }}
          data={data}
          onCreated={(projectKey) => setFlow({ kind: 'banks', projectKey })}
        />
      ) : null}
      {flow?.kind === 'banks' ? (
        <BankPickerDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setFlow(null)
            }
          }}
          data={data}
          projectKey={flow.projectKey}
          onEditManagers={(projectKey) => setFlow({ kind: 'managers', projectKey })}
          onOpenBotsPage={() => {
            setFlow(null)
            onOpenBotsPage(null)
          }}
        />
      ) : null}
      {flow?.kind === 'managers' ? (
        <ManagerPickerDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setFlow(null)
            }
          }}
          data={data}
          projectKey={flow.projectKey}
          onEditBanks={(projectKey) => setFlow({ kind: 'banks', projectKey })}
        />
      ) : null}
      <SyncProjectDialog
        open={syncTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSyncTarget(null)
          }
        }}
        data={data}
        kb={syncTarget}
        repos={scopedRepos}
        onDone={() => data.refreshAll()}
      />
    </div>
  )
}
