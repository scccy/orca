import { useEffect, useState } from 'react'
import { FolderSync, Loader2, MessageSquare, RefreshCw } from 'lucide-react'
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
import { openBotSession } from '@/components/bots/bot-session-open'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  MemoryProviderPrBotProject,
  SharedKnowledgeProjectKbInfo
} from '../../../../../shared/memory-providers'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Bot } from '../../../../../shared/bot-types'
import { runProjectKbSync } from './memory-project-kb-actions'

export function ProjectKbPrBotGuidance({
  providerId,
  supportsDocuments,
  kb,
  prBots,
  prBotsLoading,
  prBotsError,
  bots
}: {
  providerId: string
  supportsDocuments: boolean
  kb: SharedKnowledgeProjectKbInfo
  prBots: readonly MemoryProviderPrBotProject[]
  prBotsLoading: boolean
  prBotsError: string | null
  bots: readonly Bot[]
}): React.JSX.Element {
  const t = useTranslate()
  const projectPrBots = prBots.filter((entry) => entry.projectKey === kb.projectKey)
  const [selectedBotId, setSelectedBotId] = useState('')
  const selectedEntry =
    projectPrBots.find((entry) => entry.botId === selectedBotId) ?? projectPrBots[0]
  const selectedBot = selectedEntry ? bots.find((bot) => bot.id === selectedEntry.botId) : undefined
  const botLabel = selectedEntry
    ? (selectedBot?.name ?? selectedEntry.botName ?? selectedEntry.botId)
    : ''

  useEffect(() => {
    if (!projectPrBots.some((entry) => entry.botId === selectedBotId)) {
      setSelectedBotId(projectPrBots[0]?.botId ?? '')
    }
  }, [projectPrBots, selectedBotId])

  const openChat = (): void => {
    if (selectedBot?.chatSessionId) {
      openBotSession(selectedBot, selectedBot.chatSessionId)
    }
  }

  return (
    <div
      className="space-y-2 rounded-md border border-dashed border-border p-2.5 text-xs"
      data-testid="project-kb-prbot-guidance"
    >
      <p className="text-muted-foreground">
        {t(
          'settings.memory.kbPrBotGuidance',
          'Documents and Bank bindings are managed by an authorized PRBot from its own chat.'
        )}
      </p>
      {prBotsLoading && projectPrBots.length === 0 ? (
        <div className="flex items-center gap-2 text-muted-foreground" role="status">
          <Loader2 className="size-3 animate-spin" />
          <span>{t('settings.memory.kbPrBotsLoading', 'Loading authorized PRBots…')}</span>
        </div>
      ) : prBotsError ? (
        <p role="alert" className="text-destructive">
          {t('settings.memory.kbPrBotsLoadFailed', 'Could not load authorized PRBots: {{error}}', {
            error: prBotsError
          })}
        </p>
      ) : projectPrBots.length === 0 ? (
        <p role="status" className="text-muted-foreground">
          {t(
            'settings.memory.kbPrBotNone',
            'No PRBot is authorized for project {{projectKey}}. Authorize one in PRBots above first; this page cannot act as a PRBot.',
            { projectKey: kb.projectKey }
          )}
        </p>
      ) : (
        <>
          {!supportsDocuments ? (
            <p className="text-muted-foreground">
              {t(
                'settings.memory.kbPrBotDocsUnsupported',
                'This provider does not declare document management support. Other PRBot project knowledge operations may still be available from its chat.'
              )}
            </p>
          ) : null}
          {projectPrBots.length > 1 ? (
            <Select value={selectedEntry?.botId ?? ''} onValueChange={setSelectedBotId}>
              <SelectTrigger
                size="sm"
                className="w-60"
                aria-label={t('settings.memory.kbPrBotSelect', 'Select authorized PRBot')}
              >
                <SelectValue
                  placeholder={t('settings.memory.kbPrBotSelect', 'Select authorized PRBot')}
                />
              </SelectTrigger>
              <SelectContent>
                {projectPrBots.map((entry) => {
                  const bot = bots.find((item) => item.id === entry.botId)
                  return (
                    <SelectItem key={entry.botId} value={entry.botId}>
                      {bot?.name ?? entry.botName ?? entry.botId}
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>
          ) : (
            <p className="text-foreground">
              {t('settings.memory.kbPrBotAuthorizedAs', 'Authorized PRBot: {{bot}}', {
                bot: botLabel
              })}
            </p>
          )}
          {!selectedEntry ? null : !selectedBot ? (
            <p role="alert" className="text-destructive">
              {t(
                'settings.memory.kbPrBotBotUnavailable',
                'Authorized PRBot {{bot}} is not available on this host.',
                { bot: botLabel }
              )}
            </p>
          ) : !selectedBot.chatSessionId ? (
            <p role="alert" className="text-muted-foreground">
              {t(
                'settings.memory.kbPrBotNoChat',
                'PRBot {{bot}} has no chat session yet. Open a chat with it in its Home, then manage project knowledge from that chat.',
                { bot: botLabel }
              )}
            </p>
          ) : (
            <div className="space-y-2">
              <p className="text-muted-foreground">
                {t(
                  'settings.memory.kbPrBotChatGuidance',
                  'Open the authorized PRBot’s own chat and run `orca memory project` there (for example `create-kb --provider {{provider}}`, `list-kbs`, document actions, or `bind`/`unbind`). This page does not send messages automatically.',
                  { provider: providerId }
                )}
              </p>
              <Button type="button" size="xs" variant="secondary" onClick={openChat}>
                <MessageSquare className="size-3" />
                {t('settings.memory.kbPrBotOpenChat', 'Open PRBot chat')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

export function ProjectKbSync({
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
