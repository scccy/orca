import { useEffect, useState } from 'react'
import { BookOpen, Loader2, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  MemoryProviderPrBotProject,
  PublicMemoryProviderInfo,
  SharedKnowledgeProjectKbInfo
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { onMemoryProvidersChanged } from '@/runtime/memory-providers/memory-providers-client'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { fetchPrBots, fetchProjectKbs } from './memory-project-kb-actions'
import { ProjectKbPrBotGuidance, ProjectKbSync } from './MemoryProjectKbParts'

type MemoryProjectKbsSectionProps = {
  target: RuntimeClientTarget
  providers: readonly PublicMemoryProviderInfo[]
}

export function MemoryProjectKbsSection({
  target,
  providers
}: MemoryProjectKbsSectionProps): React.JSX.Element {
  const kbProviders = providers.filter(
    (item) => item.enabled && item.descriptor.capabilities.sharedKnowledgeBase
  )
  const [pickedProviderId, setPickedProviderId] = useState<string>('')
  const activeProvider =
    kbProviders.find((item) => item.descriptor.id === pickedProviderId) ?? kbProviders[0] ?? null
  const activeProviderId = activeProvider?.descriptor.id
  return (
    <ProviderProjectKbs
      key={JSON.stringify([getRuntimeTargetHostId(target), activeProviderId])}
      target={target}
      providers={kbProviders}
      activeProviderId={activeProviderId}
      onPick={setPickedProviderId}
    />
  )
}

function ProviderProjectKbs({
  target,
  providers: kbProviders,
  activeProviderId,
  onPick
}: MemoryProjectKbsSectionProps & {
  activeProviderId: string | undefined
  onPick: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRuntimeTargetHostId(target)
  const allRepos = useAppStoreKey('repos')
  const scopedRepos = allRepos.filter((repo) => getRepoExecutionHostId(repo) === hostId)
  const bots = useHostBots(hostId)

  const [kbs, setKbs] = useState<SharedKnowledgeProjectKbInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [prBots, setPrBots] = useState<MemoryProviderPrBotProject[]>([])
  const [prBotsLoading, setPrBotsLoading] = useState(true)
  const [prBotsError, setPrBotsError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [expandedKb, setExpandedKb] = useState<string | null>(null)
  const refresh = (): void => {
    setLoading(true)
    setPrBotsLoading(true)
    setRevision((value) => value + 1)
  }

  useEffect(() => {
    if (!activeProviderId) {
      return
    }
    let canceled = false
    void fetchProjectKbs(target, activeProviderId).then((result) => {
      if (canceled) {
        return
      }
      setLoading(false)
      if (result.ok) {
        setKbs(result.kbs)
        setError(null)
      } else {
        setError(result.error)
      }
    })
    void fetchPrBots(target).then((result) => {
      if (canceled) {
        return
      }
      setPrBotsLoading(false)
      if (result.ok) {
        setPrBots(result.projects)
        setPrBotsError(null)
      } else {
        setPrBotsError(result.error)
      }
    })
    const stopListening = onMemoryProvidersChanged(() => {
      if (!canceled) {
        refresh()
      }
    }, hostId)
    return () => {
      canceled = true
      stopListening()
    }
  }, [activeProviderId, target, revision, hostId])

  return (
    <SettingsGroup
      title={t('settings.memory.projectKbsTitle', 'Shared project knowledge bases (L3 read-only)')}
      description={t(
        'settings.memory.projectKbsDescription',
        'Repository-level shared knowledge bases are read-only for bots and updated via controlled build or incremental sync.'
      )}
      action={
        activeProviderId ? (
          <Button variant="ghost" size="xs" onClick={refresh} disabled={loading}>
            <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
            {t('settings.memory.refresh', 'Refresh')}
          </Button>
        ) : undefined
      }
    >
      {!activeProviderId ? (
        <div className="py-4 text-xs text-muted-foreground">
          {t(
            'settings.memory.noSharedKbProvider',
            'Enable a memory plugin with sharedKnowledgeBase capability to manage project knowledge bases.'
          )}
        </div>
      ) : (
        <div className="space-y-4 py-3">
          {kbProviders.length > 1 ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-muted-foreground">
                {t('settings.memory.kbProviderLabel', 'Knowledge base provider')}
              </span>
              <Select value={activeProviderId} onValueChange={onPick}>
                <SelectTrigger size="sm" className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {kbProviders.map((item) => (
                    <SelectItem key={item.descriptor.id} value={item.descriptor.id}>
                      {item.descriptor.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 p-2.5">
            <ProjectKbSync
              target={target}
              providerId={activeProviderId}
              repos={scopedRepos}
              onSynced={refresh}
            />
          </div>

          {loading && kbs.length === 0 ? (
            <div
              className="flex items-center gap-2 py-2 text-xs text-muted-foreground"
              role="status"
            >
              <Loader2 className="size-3.5 animate-spin" />
              <span>{t('settings.memory.loadingKbs', 'Loading project knowledge bases…')}</span>
            </div>
          ) : error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : kbs.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.memory.noProjectKbs',
                'No project knowledge bases have been indexed yet.'
              )}
            </p>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border">
              {kbs.map((kb) => (
                <div key={`${kb.projectKey}:${kb.kbId}`} className="space-y-2 px-3 py-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <BookOpen className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="text-[13px] font-medium text-foreground">
                          {kb.name || kb.projectKey}
                        </span>
                        <Badge variant="compactOutline">
                          {t('settings.memory.readOnlySharedBadge', 'RO shared')}
                        </Badge>
                        {typeof kb.docCount === 'number' ? (
                          <Badge variant="compactMuted">
                            {t('settings.memory.kbDocCount', '{{count}} docs', {
                              count: kb.docCount,
                              defaultValue_one: '{{count}} doc'
                            })}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                        <code className="font-mono">{kb.projectKey}</code>
                        <span>·</span>
                        <span>
                          {t('settings.memory.kbLinkedBots', '{{count}} linked bots', {
                            count: kb.linkedBotIds.length,
                            defaultValue_one: '{{count}} linked bot'
                          })}
                        </span>
                        {kb.lastSyncedAt ? (
                          <>
                            <span>·</span>
                            <span>{kb.lastSyncedAt}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <ProjectKbSync
                        target={target}
                        providerId={activeProviderId}
                        repos={scopedRepos}
                        kb={kb}
                        onSynced={refresh}
                      />
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          const key = `${kb.projectKey}:${kb.kbId}`
                          setExpandedKb((current) => (current === key ? null : key))
                        }}
                      >
                        {t('settings.memory.manageKb', 'Manage')}
                      </Button>
                    </div>
                  </div>
                  {expandedKb === `${kb.projectKey}:${kb.kbId}` ? (
                    <ProjectKbPrBotGuidance
                      providerId={activeProviderId}
                      supportsDocuments={
                        kbProviders.find((item) => item.descriptor.id === activeProviderId)
                          ?.descriptor.capabilities.sharedKnowledgeDocs === true
                      }
                      kb={kb}
                      prBots={prBots}
                      prBotsLoading={prBotsLoading}
                      prBotsError={prBotsError}
                      bots={bots}
                    />
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </SettingsGroup>
  )
}
