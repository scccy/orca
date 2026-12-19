import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { syncMemoryProjectKb } from '@/runtime/memory-providers/memory-providers-client'
import type { SharedKnowledgeProjectKbInfo } from '../../../../../../shared/memory-providers'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { MemoryV2Data } from './use-memory-v2-data'
import { V2Field, V2Info, V2Modal } from './memory-v2-ui'
import { ProjectHint } from './ProjectFlowShared'

const NO_DIRECTORY = '__none__'

export function SyncProjectDialog({
  open,
  onOpenChange,
  data,
  kb,
  repos,
  onDone
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  data: MemoryV2Data
  kb: SharedKnowledgeProjectKbInfo | null
  repos: readonly Repo[]
  onDone: () => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [source, setSource] = useState(NO_DIRECTORY)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setSource(NO_DIRECTORY)
      setError(null)
    }
  }, [open, kb?.projectKey])

  const provider = data.provider
  const providerUsable = Boolean(
    provider?.enabled && provider.descriptor.capabilities.sharedKnowledgeBase
  )

  const submit = async (): Promise<void> => {
    if (!provider || !providerUsable || !kb || busy) {
      return
    }
    const repo = repos.find((entry) => entry.id === source)
    setBusy(true)
    setError(null)
    try {
      const res = await syncMemoryProjectKb(data.target, {
        providerId: provider.descriptor.id,
        projectKey: kb.projectKey,
        projectName: kb.name,
        ...(repo ? { directory: repo.path } : {})
      })
      await onDone()
      if (repo) {
        const imported = res.ingestedCount ?? 0
        if (imported > 0) {
          toast.success(
            t(
              'settings.memory.v2.syncDoneToastCount',
              'Synced "{{name}}" ({{count}} documents imported)',
              { name: kb.name, count: imported }
            )
          )
        } else {
          toast.message(
            t(
              'settings.memory.v2.syncNoNewDocsToast',
              'Synced "{{name}}": no new documents were imported.',
              { name: kb.name }
            )
          )
        }
      } else {
        toast.message(
          t(
            'settings.memory.v2.syncNoDirToast',
            'No local project folder confirmed; checked that "{{name}}" knowledge base exists (no documents imported).',
            { name: kb.name }
          )
        )
      }
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <V2Modal
      open={open}
      onOpenChange={onOpenChange}
      widthClass="sm:max-w-[480px]"
      title={t('settings.memory.v2.syncModalTitle', 'Sync project knowledge base')}
      titleHint={kb ? <ProjectHint name={kb.name} projectKey={kb.projectKey} /> : undefined}
      footer={
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mr-auto"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {t('settings.memory.cancelAction', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="theme-accent"
            size="sm"
            disabled={!providerUsable || busy || !kb}
            data-testid="v2-sync-confirm"
            onClick={() => void submit()}
          >
            {busy
              ? t('settings.memory.v2.syncingAction', 'Syncing…')
              : t('settings.memory.v2.syncConfirmAction', 'Sync')}
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <V2Info>
          {t(
            'settings.memory.v2.syncDirectoryExplain',
            "Documents are imported only from a project folder you choose here. The host verifies the folder's authoritative project ID matches this knowledge base; if the folder cannot be verified to match, no documents are imported."
          )}
        </V2Info>
        <V2Field
          label={t('settings.memory.v2.syncDirectoryLabel', 'Project folder')}
          htmlFor="v2-sync-directory"
        >
          <Select value={source} onValueChange={setSource}>
            <SelectTrigger id="v2-sync-directory" size="sm" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_DIRECTORY}>
                {t(
                  'settings.memory.v2.syncNoDirectoryOption',
                  'Do not import documents (confirm knowledge base only)'
                )}
              </SelectItem>
              {repos.map((repo) => (
                <SelectItem key={repo.id} value={repo.id}>
                  {repo.displayName} · {repo.path}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </V2Field>
        {repos.length === 0 ? (
          <p className="text-[12px] leading-4 text-muted-foreground">
            {t(
              'settings.memory.v2.syncNoReposHint',
              'No project folders are available on this host. You can still confirm the existing knowledge base without importing documents.'
            )}
          </p>
        ) : (
          <p className="text-[12px] leading-4 text-muted-foreground">
            {t(
              'settings.memory.v2.syncDirectoryHint',
              'Folder names are not matched automatically. Choose the folder only if you know it belongs to this project; mismatches are rejected by the host.'
            )}
          </p>
        )}
        {error ? (
          <p role="alert" className="text-[12.5px] leading-5 break-all text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </V2Modal>
  )
}
