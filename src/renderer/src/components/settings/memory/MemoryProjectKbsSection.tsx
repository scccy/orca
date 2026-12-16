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
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
import type { Repo } from '../../../../../shared/repository/repo-types'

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

async function runProjectKbSync(
  target: RuntimeClientTarget,
  params: { providerId: string; directory: string; projectName: string; projectKey?: string }
): Promise<
  { ok: true; res: Awaited<ReturnType<typeof syncMemoryProjectKb>> } | { ok: false; error: string }
> {
  try {
    const res = await syncMemoryProjectKb(target, params)
    return { ok: true, res }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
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

  const [kbs, setKbs] = useState<SharedKnowledgeProjectKbInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const refresh = (): void => {
    setLoading(true)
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
    return () => {
      canceled = true
    }
  }, [activeProviderId, target, revision])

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
                  <ProjectKbSync
                    target={target}
                    providerId={activeProviderId}
                    repos={scopedRepos}
                    kb={kb}
                    onSynced={refresh}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </SettingsGroup>
  )
}

function ProjectKbSync({
  target,
  providerId,
  repos,
  kb,
  onSynced
}: {
  target: RuntimeClientTarget
  providerId: string
  repos: readonly Repo[]
  kb?: SharedKnowledgeProjectKbInfo
  onSynced: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [source, setSource] = useState('')
  const [customProjectKey, setCustomProjectKey] = useState('')
  const [syncing, setSyncing] = useState(false)
  // Only the host can derive project keys from git common dirs. Never infer a source from a KB name.
  const sourceKey = (repo: Repo): string => JSON.stringify([repo.id, repo.path])
  const selected = repos.find((repo) => sourceKey(repo) === source)

  const sync = async (): Promise<void> => {
    if (!selected || syncing) {
      return
    }
    const projectKey = kb?.projectKey ?? customProjectKey.trim()
    setSyncing(true)
    const outcome = await runProjectKbSync(target, {
      providerId,
      directory: selected.path,
      projectName: kb?.name ?? selected.displayName,
      ...(projectKey ? { projectKey } : {})
    })
    setSyncing(false)
    if (!outcome.ok) {
      toast.error(outcome.error)
      return
    }
    const { res } = outcome
    setCustomProjectKey('')
    onSynced()
    toast.success(
      res.created
        ? t('settings.memory.kbCreatedToast', 'Created KB {{projectKey}} ({{count}} docs).', {
            projectKey: res.projectKey,
            count: res.ingestedCount
          })
        : t('settings.memory.kbSyncedToast', 'Synced {{projectKey}} ({{count}} docs ingested).', {
            projectKey: res.projectKey,
            count: res.ingestedCount
          })
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        value={selected ? source : ''}
        onValueChange={setSource}
        disabled={syncing || repos.length === 0}
      >
        <SelectTrigger
          size="sm"
          className="w-56"
          title={selected?.path}
          aria-label={t('settings.memory.selectProjectRepo', 'Select project…')}
        >
          <SelectValue placeholder={t('settings.memory.selectProjectRepo', 'Select project…')} />
        </SelectTrigger>
        <SelectContent>
          {repos.map((repo) => (
            <SelectItem key={repo.id} value={sourceKey(repo)}>
              {repo.displayName} · {repo.path}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!kb ? (
        <Input
          type="text"
          variant="code"
          density="compact"
          disabled={syncing}
          value={customProjectKey}
          placeholder={t(
            'settings.memory.optionalProjectKeyPlaceholder',
            'Optional projectKey override'
          )}
          onChange={(event) => setCustomProjectKey(event.target.value)}
          className="min-w-44 flex-1"
        />
      ) : null}
      <Button
        type="button"
        size={kb ? 'xs' : 'sm'}
        variant={kb ? 'outline' : 'secondary'}
        disabled={syncing || !selected}
        onClick={() => void sync()}
      >
        {syncing ? (
          <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
        ) : kb ? (
          <RefreshCw className="size-3" />
        ) : (
          <FolderSync className="size-3.5" />
        )}
        {kb
          ? t('settings.memory.incrementalSync', 'Incremental sync')
          : t('settings.memory.buildOrSyncKb', 'Build / Sync KB')}
      </Button>
    </div>
  )
}
