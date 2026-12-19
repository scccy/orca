import { useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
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
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { syncMemoryProjectKb } from '@/runtime/memory-providers/memory-providers-client'
import type { MemoryV2Data } from './use-memory-v2-data'
import { validateProjectNameAndKey } from './memory-v2-helpers'
import { V2Details, V2Field, V2Info, V2Modal } from './memory-v2-ui'
import { MemoryFolderIcon } from './memory-v2-arts'
import { FlowSteps } from './ProjectFlowShared'

function repoKey(repo: Repo): string {
  return JSON.stringify([repo.id, repo.path])
}

export function CreateKbDialog({
  open,
  onOpenChange,
  data,
  onCreated
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  data: MemoryV2Data
  onCreated: (projectKey: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const allRepos = useAppStoreKey('repos')
  const repos = useMemo(
    () => allRepos.filter((repo) => getRepoExecutionHostId(repo) === data.hostId),
    [allRepos, data.hostId]
  )
  const [source, setSource] = useState('')
  const [name, setName] = useState('')
  const [projectKeyInput, setProjectKeyInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      return
    }
    setSource('')
    setName('')
    setProjectKeyInput('')
    setBusy(false)
    setSubmitError(null)
  }, [open])

  const pickSource = (value: string): void => {
    setSource(value)
    setSubmitError(null)
    if (value === '__manual__') {
      setName('')
      return
    }
    const repo = repos.find((candidate) => repoKey(candidate) === value)
    if (repo) {
      setName(repo.displayName)
    }
  }

  const selectedRepo = useMemo(
    () => repos.find((candidate) => repoKey(candidate) === source),
    [repos, source]
  )
  const trimmedName = name.trim()
  const trimmedKey = projectKeyInput.trim()
  const validation = useMemo(
    () =>
      selectedRepo
        ? trimmedName.length === 0
          ? 'empty'
          : null
        : validateProjectNameAndKey(name, projectKeyInput, data.projectKbs),
    [data.projectKbs, name, projectKeyInput, selectedRepo, trimmedName]
  )
  const touched = trimmedName.length > 0 || (!selectedRepo && trimmedKey.length > 0)
  const validationError =
    validation === 'invalid'
      ? t(
          'settings.memory.v2.projectKeyInvalid',
          'Name and ID may use letters, numbers, dots, hyphens, underscores, and slashes.'
        )
      : validation === 'duplicate'
        ? t(
            'settings.memory.v2.projectDuplicate',
            'That project or ID already exists. Sync the existing knowledge base instead.'
          )
        : null
  const kbProvider = data.provider
  const providerUsable = Boolean(
    kbProvider?.enabled && kbProvider.descriptor.capabilities.sharedKnowledgeBase
  )
  const canSubmit = Boolean(
    providerUsable && trimmedName.length > 0 && validation === null && !busy
  )

  const submit = async (): Promise<void> => {
    if (!kbProvider || !canSubmit) {
      return
    }
    setBusy(true)
    setSubmitError(null)
    try {
      const res = selectedRepo
        ? await syncMemoryProjectKb(data.target, {
            providerId: kbProvider.descriptor.id,
            directory: selectedRepo.path,
            projectName: trimmedName
          })
        : await syncMemoryProjectKb(data.target, {
            providerId: kbProvider.descriptor.id,
            projectKey: trimmedKey.length > 0 ? trimmedKey : trimmedName,
            projectName: trimmedName
          })
      await data.refreshProjects()
      if (res.created === false) {
        toast.message(
          t(
            'settings.memory.v2.projectExistsToast',
            'That knowledge base already exists; opened the existing one.',
            { name: trimmedName }
          )
        )
      } else {
        toast.success(
          t('settings.memory.v2.projectCreatedToast', 'Created knowledge base "{{name}}"', {
            name: trimmedName
          })
        )
      }
      onCreated(res.projectKey)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setSubmitError(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <V2Modal
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) {
          return
        }
        onOpenChange(next)
      }}
      busy={busy}
      widthClass="sm:max-w-[562px]"
      title={t('settings.memory.v2.createProjectTitle', 'Create shared project knowledge base')}
      titleHint={<FlowSteps step={1} />}
      footer={
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {t('settings.memory.cancelAction', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="theme-accent"
            size="sm"
            disabled={!canSubmit}
            data-testid="v2-project-create-submit"
            onClick={() => void submit()}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('settings.memory.v2.createAndContinueAction', 'Create and continue')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {!providerUsable ? (
          <V2Info tone="warn">
            {t(
              'settings.memory.v2.noKbProvider',
              'No shared knowledge base plugin is available. Enable a plugin that supports shared knowledge bases in Memory plugins first.'
            )}
          </V2Info>
        ) : null}
        <V2Field
          label={t('settings.memory.v2.selectProjectLabel', 'Choose project')}
          htmlFor="v2-project-source"
        >
          <Select value={source} onValueChange={pickSource}>
            <SelectTrigger id="v2-project-source" size="sm" className="w-full">
              <SelectValue
                placeholder={t('settings.memory.v2.selectProjectPlaceholder', 'Select a project')}
              />
            </SelectTrigger>
            <SelectContent>
              {repos.map((repo) => (
                <SelectItem key={repoKey(repo)} value={repoKey(repo)}>
                  {repo.displayName} · {repo.path}
                </SelectItem>
              ))}
              <SelectItem value="__manual__">
                {t('settings.memory.v2.manualProjectOption', 'Enter project name manually')}
              </SelectItem>
            </SelectContent>
          </Select>
        </V2Field>
        <V2Field
          label={t('settings.memory.v2.projectNameLabel', 'Project name')}
          htmlFor="v2-project-name"
        >
          <Input
            id="v2-project-name"
            value={name}
            maxLength={56}
            disabled={busy}
            placeholder={t('settings.memory.v2.projectNamePlaceholder', 'e.g. orca-ui')}
            onChange={(event) => {
              setName(event.target.value)
              setSubmitError(null)
            }}
          />
        </V2Field>
        {selectedRepo ? (
          <p className="text-[12px] leading-4.5 text-muted-foreground">
            {t(
              'settings.memory.v2.authoritativeKeyHint',
              'Existing projects use the authoritative project ID that the host derives from the folder; custom IDs are not applied.'
            )}
          </p>
        ) : null}
        {selectedRepo ? null : (
          <V2Details
            summary={t('settings.memory.v2.customKeyDetails', 'Custom project ID (optional)')}
          >
            <V2Field
              label="Project Key"
              htmlFor="v2-project-key"
              hint={t(
                'settings.memory.v2.projectKeyHint',
                'The project ID is unique within the current workspace.'
              )}
            >
              <Input
                id="v2-project-key"
                variant="code"
                value={projectKeyInput}
                maxLength={72}
                disabled={busy}
                placeholder={t(
                  'settings.memory.v2.projectKeyPlaceholder',
                  'Defaults to the project name'
                )}
                onChange={(event) => {
                  setProjectKeyInput(event.target.value)
                  setSubmitError(null)
                }}
              />
            </V2Field>
          </V2Details>
        )}
        {touched && validationError ? (
          <p role="alert" className="text-[12.5px] leading-4.5 text-destructive">
            {validationError}
          </p>
        ) : null}
        {submitError ? (
          <p role="alert" className="text-[12.5px] leading-4.5 text-destructive">
            {submitError}
          </p>
        ) : null}
        <V2Info className="flex items-start gap-2.5">
          <MemoryFolderIcon size={16} />
          <span>
            {t(
              'settings.memory.v2.createProjectInfo',
              'The knowledge base is kept after creation. You can return to the project any time to link banks and authorize managers.'
            )}
          </span>
        </V2Info>
      </div>
    </V2Modal>
  )
}
