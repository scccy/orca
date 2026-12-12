import { useEffect, useState } from 'react'
import { BookOpen, FolderSync, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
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
import { useAppStore } from '@/store'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  PublicMemoryProviderInfo,
  SharedKnowledgeProjectKbInfo
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  listMemoryProjectKbs,
  syncMemoryProjectKb
} from '@/runtime/memory-providers/memory-providers-client'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { runWithFinally } from './memory-provider-presentation'

type MemoryProjectKbsSectionProps = {
  target: RuntimeClientTarget
  providers: readonly PublicMemoryProviderInfo[]
}

async function fetchProjectKbs(
  target: RuntimeClientTarget,
  providerId: string
): Promise<{ ok: true; kbs: SharedKnowledgeProjectKbInfo[] } | { ok: false; error: string }> {
  try {
    const response = await listMemoryProjectKbs(target, { providerId })
    return { ok: true, kbs: response.kbs }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function MemoryProjectKbsSection({
  target,
  providers
}: MemoryProjectKbsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRuntimeTargetHostId(target)
  const allRepos = useAppStore((state) => state.repos)
  const scopedRepos = allRepos.filter((repo) => getRepoExecutionHostId(repo) === hostId)

  const kbProviders = providers.filter(
    (item) => item.enabled && item.descriptor.capabilities.sharedKnowledgeBase
  )
  const [pickedProviderId, setPickedProviderId] = useState<string>('')
  const activeProvider =
    kbProviders.find((item) => item.descriptor.id === pickedProviderId) ?? kbProviders[0] ?? null
  const activeProviderId = activeProvider?.descriptor.id ?? null

  const [kbs, setKbs] = useState<SharedKnowledgeProjectKbInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [syncingKey, setSyncingKey] = useState<string | null>(null)
  const [selectedRepoId, setSelectedRepoId] = useState<string>('')
  const [customProjectKey, setCustomProjectKey] = useState('')
  const [buildingNew, setBuildingNew] = useState(false)

  const effectiveRepo =
    scopedRepos.find((repo) => repo.id === selectedRepoId) ?? scopedRepos[0] ?? null

  const loadKbs = async (): Promise<void> => {
    if (!activeProviderId) {
      setKbs([])
      setError(null)
      return
    }
    setLoading(true)
    const result = await fetchProjectKbs(target, activeProviderId)
    setLoading(false)
    if (result.ok) {
      setKbs(result.kbs)
      setError(null)
    } else {
      setError(result.error)
    }
  }

  useEffect(() => {
    let canceled = false
    const run = async (): Promise<void> => {
      if (!activeProviderId) {
        if (!canceled) {
          setKbs([])
          setError(null)
          setLoading(false)
        }
        return
      }
      const result = await fetchProjectKbs(target, activeProviderId)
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
    }
    void run()
    return () => {
      canceled = true
    }
  }, [activeProviderId, target])

  const handleSyncExisting = async (kb: SharedKnowledgeProjectKbInfo): Promise<void> => {
    if (!activeProviderId) {
      return
    }
    const matchingRepo = scopedRepos.find((repo) => repo.displayName === kb.name)
    setSyncingKey(kb.projectKey)
    await runWithFinally(
      async () => {
        try {
          const res = await syncMemoryProjectKb(target, {
            providerId: activeProviderId,
            projectKey: kb.projectKey,
            projectName: kb.name,
            ...(matchingRepo ? { directory: matchingRepo.path } : {})
          })
          await loadKbs()
          toast.success(
            t('settings.memory.kbSyncedToast', 'Synced {{projectKey}} ({{count}} docs ingested).', {
              projectKey: res.projectKey,
              count: res.ingestedCount
            })
          )
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err))
        }
      },
      () => setSyncingKey(null)
    )
  }

  const handleBuildOrSyncProject = async (): Promise<void> => {
    if (!activeProviderId) {
      return
    }
    const trimmedKey = customProjectKey.trim()
    if (!effectiveRepo && !trimmedKey) {
      return
    }
    setBuildingNew(true)
    await runWithFinally(
      async () => {
        try {
          const res = await syncMemoryProjectKb(target, {
            providerId: activeProviderId,
            ...(effectiveRepo
              ? { directory: effectiveRepo.path, projectName: effectiveRepo.displayName }
              : {}),
            ...(trimmedKey ? { projectKey: trimmedKey } : {})
          })
          setCustomProjectKey('')
          await loadKbs()
          toast.success(
            res.created
              ? t('settings.memory.kbCreatedToast', 'Created KB {{projectKey}} ({{count}} docs).', {
                  projectKey: res.projectKey,
                  count: res.ingestedCount
                })
              : t(
                  'settings.memory.kbSyncedToast',
                  'Synced {{projectKey}} ({{count}} docs ingested).',
                  {
                    projectKey: res.projectKey,
                    count: res.ingestedCount
                  }
                )
          )
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err))
        }
      },
      () => setBuildingNew(false)
    )
  }

  return (
    <SettingsGroup
      title={t('settings.memory.projectKbsTitle', 'Shared project knowledge bases (L3 read-only)')}
      description={t(
        'settings.memory.projectKbsDescription',
        'Repository-level shared knowledge bases are read-only for bots and updated via controlled build or incremental sync.'
      )}
      action={
        activeProviderId ? (
          <Button variant="ghost" size="xs" onClick={() => void loadKbs()} disabled={loading}>
            <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
            {t('settings.memory.refresh', 'Refresh')}
          </Button>
        ) : undefined
      }
    >
      {!activeProvider ? (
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
              <Select value={activeProvider.descriptor.id} onValueChange={setPickedProviderId}>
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
            {scopedRepos.length > 0 ? (
              <Select
                value={effectiveRepo?.id ?? ''}
                onValueChange={(value) => setSelectedRepoId(value)}
              >
                <SelectTrigger size="sm" className="w-56">
                  <SelectValue
                    placeholder={t('settings.memory.selectProjectRepo', 'Select project…')}
                  />
                </SelectTrigger>
                <SelectContent>
                  {scopedRepos.map((repo) => (
                    <SelectItem key={repo.id} value={repo.id}>
                      {repo.displayName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <Input
              type="text"
              variant="code"
              density="compact"
              value={customProjectKey}
              placeholder={t(
                'settings.memory.optionalProjectKeyPlaceholder',
                'Optional projectKey override'
              )}
              onChange={(event) => setCustomProjectKey(event.target.value)}
              className="min-w-44 flex-1"
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={buildingNew || (!effectiveRepo && !customProjectKey.trim())}
              onClick={() => void handleBuildOrSyncProject()}
            >
              {buildingNew ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <FolderSync className="size-3.5" />
              )}
              {t('settings.memory.buildOrSyncKb', 'Build / Sync KB')}
            </Button>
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
                <div
                  key={`${kb.projectKey}:${kb.kbId}`}
                  className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                >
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
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={syncingKey === kb.projectKey}
                    onClick={() => void handleSyncExisting(kb)}
                  >
                    {syncingKey === kb.projectKey ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <RefreshCw className="size-3" />
                    )}
                    {t('settings.memory.incrementalSync', 'Incremental sync')}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </SettingsGroup>
  )
}
