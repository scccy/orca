import { useEffect, useState } from 'react'
import { Loader2, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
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
import { useHostBots } from '@/lib/bot-catalog'
import {
  grantMemoryPrBotProject,
  listMemoryPrBots,
  revokeMemoryPrBotProject
} from '@/runtime/memory-providers/memory-providers-client'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { MemoryProviderPrBotProject } from '../../../../../shared/memory-providers'
import { SettingsGroup } from '../section-layout/SettingsGroup'

type MemoryPrBotsSectionProps = {
  target: RuntimeClientTarget
}

async function grantPrBotProject(
  target: RuntimeClientTarget,
  botId: string,
  projectKey: string
): Promise<{ ok: true } | { ok: false; error: unknown }> {
  try {
    await grantMemoryPrBotProject(target, { botId, projectKey })
    return { ok: true }
  } catch (error) {
    return { ok: false, error }
  }
}

export function MemoryPrBotsSection({ target }: MemoryPrBotsSectionProps): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRuntimeTargetHostId(target)
  const bots = useHostBots(hostId)
  const [projects, setProjects] = useState<MemoryProviderPrBotProject[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [botId, setBotId] = useState('')
  const [projectKey, setProjectKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let canceled = false
    void listMemoryPrBots(target)
      .then((result) => {
        if (canceled) {
          return
        }
        setProjects(result.projects)
        setError(null)
      })
      .catch((err: unknown) => {
        if (!canceled) {
          setError(err instanceof Error ? err.message : String(err))
        }
      })
      .finally(() => {
        if (!canceled) {
          setLoading(false)
        }
      })
    return () => {
      canceled = true
    }
  }, [target, revision])

  const refresh = (): void => {
    setLoading(true)
    setRevision((value) => value + 1)
  }

  const grant = async (): Promise<void> => {
    if (!botId || !projectKey.trim() || saving) {
      return
    }
    setSaving(true)
    const result = await grantPrBotProject(target, botId, projectKey.trim())
    if (result.ok) {
      setProjectKey('')
      toast.success(t('settings.memory.prBotGrantedToast', 'PRBot project authorization saved.'))
      refresh()
    } else {
      toast.error(result.error instanceof Error ? result.error.message : String(result.error))
    }
    setSaving(false)
  }

  const revoke = async (project: MemoryProviderPrBotProject): Promise<void> => {
    try {
      await revokeMemoryPrBotProject(target, {
        botId: project.botId,
        projectKey: project.projectKey
      })
      toast.success(t('settings.memory.prBotRevokedToast', 'PRBot project authorization revoked.'))
      refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <SettingsGroup
      title={t('settings.memory.prBotsTitle', 'PRBot project authorizations')}
      description={t(
        'settings.memory.prBotsDescription',
        'Authorize a bot chat to manage one project. Each PRBot can bind to only one project; multiple PRBots may share a project.'
      )}
      action={
        <Button variant="ghost" size="xs" onClick={refresh} disabled={loading}>
          <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
          {t('settings.memory.refresh', 'Refresh')}
        </Button>
      }
    >
      <div className="space-y-3 py-3">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 p-2.5">
          <Select value={botId} onValueChange={setBotId} disabled={bots.length === 0 || saving}>
            <SelectTrigger
              size="sm"
              className="w-48"
              aria-label={t('settings.memory.prBotSelectBot', 'Select PRBot')}
            >
              <SelectValue placeholder={t('settings.memory.prBotSelectBot', 'Select PRBot')} />
            </SelectTrigger>
            <SelectContent>
              {bots.map((bot) => (
                <SelectItem key={bot.id} value={bot.id}>
                  {bot.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            type="text"
            variant="code"
            density="compact"
            value={projectKey}
            disabled={saving}
            placeholder={t('settings.memory.prBotProjectKeyPlaceholder', 'Project key')}
            onChange={(event) => setProjectKey(event.target.value)}
            className="min-w-44 flex-1"
          />
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!botId || !projectKey.trim() || saving}
            onClick={() => void grant()}
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
            {t('settings.memory.prBotGrant', 'Authorize project')}
          </Button>
        </div>

        {loading && projects.length === 0 ? (
          <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground" role="status">
            <Loader2 className="size-3.5 animate-spin" />
            <span>{t('settings.memory.loadingPrBots', 'Loading PRBot authorizations…')}</span>
          </div>
        ) : error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : projects.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t('settings.memory.noPrBots', 'No PRBot project authorizations yet.')}
          </p>
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border">
            {projects.map((project) => (
              <div
                key={project.botId}
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <ShieldCheck className="size-3.5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-foreground">
                      {project.botName ?? project.botId}
                    </div>
                    <div className="text-2xs text-muted-foreground">
                      <code className="font-mono">{project.botId}</code>
                      <span> · </span>
                      <code className="font-mono">{project.projectKey}</code>
                    </div>
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => void revoke(project)}
                >
                  <Trash2 className="size-3" />
                  {t('settings.memory.prBotRevoke', 'Revoke')}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </SettingsGroup>
  )
}
