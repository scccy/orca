import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { MemoryProviderPrBotProject } from '../../../../../../shared/memory-providers'
import {
  grantMemoryPrBotProject,
  listMemoryPrBots,
  revokeMemoryPrBotProject
} from '@/runtime/memory-providers/memory-providers-client'
import type { MemoryV2Data } from './use-memory-v2-data'
import { countProjectLinkedBanks } from './memory-v2-banks'
import { V2Info, V2Modal } from './memory-v2-ui'
import { FlowSteps, ProjectHint, ReadbackNotice } from './ProjectFlowShared'
import { ManagerPickerList } from './ManagerPickerList'

export function ManagerPickerDialog({
  open,
  onOpenChange,
  data,
  projectKey,
  onEditBanks
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  data: MemoryV2Data
  projectKey: string | null
  onEditBanks: (projectKey: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const kb = projectKey
    ? data.projectKbs.find((entry) => entry.projectKey === projectKey)
    : undefined
  const provider = data.provider
  const providerUsable = Boolean(
    provider?.enabled && provider.descriptor.capabilities.sharedKnowledgeBase
  )
  const currentManagers = useMemo(
    () => data.prBots.filter((entry) => entry.projectKey === projectKey),
    [data.prBots, projectKey]
  )
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<{
    added: string[]
    removed: MemoryProviderPrBotProject[]
  } | null>(null)
  const initializedFor = useRef<string | null>(null)

  useEffect(() => {
    if (!open) {
      initializedFor.current = null
      setConfirming(null)
      return
    }
    const key = projectKey ?? ''
    if (initializedFor.current === key) {
      return
    }
    initializedFor.current = key
    setSelected(new Set(currentManagers.map((entry) => entry.botId)))
    setError(null)
    setConfirming(null)
  }, [currentManagers, open, projectKey])

  const occupiedBy = useMemo(() => {
    const map = new Map<string, MemoryProviderPrBotProject>()
    for (const entry of data.prBots) {
      if (entry.projectKey === projectKey) {
        continue
      }
      map.set(entry.botId, entry)
    }
    return map
  }, [data.prBots, projectKey])

  const projectNameFor = (entry: MemoryProviderPrBotProject): string =>
    entry.projectName ||
    data.projectKbs.find((candidate) => candidate.projectKey === entry.projectKey)?.name ||
    entry.projectKey

  const botName = (botId: string): string => {
    const bot = data.bots.find((candidate) => candidate.id === botId)
    return bot?.name || data.prBots.find((entry) => entry.botId === botId)?.botName || botId
  }

  const toggle = (botId: string, checked: boolean): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (checked) {
        next.add(botId)
      } else {
        next.delete(botId)
      }
      return next
    })
    setError(null)
  }

  const readbackManagers = async (): Promise<MemoryProviderPrBotProject[]> => {
    const after = await listMemoryPrBots(data.target)
    const current = after.projects.filter((entry) => entry.projectKey === projectKey)
    setSelected(new Set(current.map((entry) => entry.botId)))
    return current
  }

  const runSave = async (added: string[], removed: MemoryProviderPrBotProject[]): Promise<void> => {
    setBusy(true)
    setError(null)
    const failures: string[] = []
    for (const entry of removed) {
      try {
        await revokeMemoryPrBotProject(data.target, {
          botId: entry.botId,
          projectKey: projectKey ?? undefined
        })
      } catch (err) {
        failures.push(
          `${botName(entry.botId)}: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }
    for (const botId of added) {
      try {
        await grantMemoryPrBotProject(data.target, {
          botId,
          projectKey: projectKey ?? ''
        })
      } catch (err) {
        failures.push(`${botName(botId)}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    try {
      const readback = await readbackManagers()
      await data.refreshAll()
      if (failures.length > 0) {
        const message = t(
          'settings.memory.v2.managerSavePartial',
          '{{failed}} changes did not succeed. Current authorization was re-read (current manager PRBot: {{current}}): {{reasons}}',
          {
            failed: failures.length,
            current:
              readback.map((entry) => botName(entry.botId)).join('、') ||
              t('settings.memory.v2.noneLabel', 'None'),
            reasons: failures.join('；')
          }
        )
        setError(message)
        toast.error(message)
        return
      }
      toast.success(
        added.length === 0 && removed.length > 0
          ? t(
              'settings.memory.v2.managerRevokedToast',
              'Manager authorization revoked; memory-bank links are unchanged'
            )
          : t(
              'settings.memory.v2.managerSavedToast',
              'Saved manager authorization for "{{name}}"',
              {
                name: kb?.name ?? projectKey ?? ''
              }
            )
      )
      onOpenChange(false)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      toast.error(message)
      await data.refreshAll()
    } finally {
      setBusy(false)
    }
  }

  const requestSave = async (): Promise<void> => {
    if (!providerUsable) {
      return
    }
    const ids = [...selected]
    const existingIds = currentManagers.map((entry) => entry.botId)
    const added = ids.filter((id) => !existingIds.includes(id))
    const removed = currentManagers.filter((entry) => !ids.includes(entry.botId))
    if (added.length === 0 && removed.length === 0) {
      onOpenChange(false)
      return
    }
    if (added.length > 0) {
      setBusy(true)
      setError(null)
      try {
        const fresh = await listMemoryPrBots(data.target)
        const conflict = added.find((id) =>
          fresh.projects.some((entry) => entry.projectKey !== projectKey && entry.botId === id)
        )
        if (conflict) {
          setError(
            t(
              'settings.memory.v2.managerOccupiedConflict',
              'This PRBot is already occupied by another project. Choose again.'
            )
          )
          await data.refreshAll()
          return
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setError(message)
        return
      } finally {
        setBusy(false)
      }
    }
    if (removed.length > 0) {
      setConfirming({ added, removed })
      return
    }
    await runSave(added, removed)
  }

  const confirmRemoved = confirming
    ? confirming.removed.map((entry) => botName(entry.botId)).join('、')
    : ''
  const renderBody = (): React.JSX.Element => {
    if (!kb) {
      return (
        <ReadbackNotice
          loading={data.projectKbsLoading}
          error={data.projectKbsError}
          onRetry={() => void data.refreshProjects()}
        />
      )
    }
    return (
      <div className="space-y-3.5">
        <ProjectHint name={kb.name} projectKey={kb.projectKey} />
        <p className="text-[13px] leading-5 text-muted-foreground">
          {t(
            'settings.memory.v2.managerRole',
            '{{count}} memory banks linked. Designate one or more PRBots to manage this project; each PRBot manages only one project.',
            {
              count: countProjectLinkedBanks(data.bots, provider, kb.linkedBotIds)
            }
          )}
        </p>
        <ManagerPickerList
          bots={data.bots}
          occupiedBy={occupiedBy}
          selected={selected}
          currentManagers={currentManagers}
          projectNameFor={projectNameFor}
          busy={busy}
          onToggle={toggle}
        />
        <V2Info className="flex items-start gap-2.5">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            {t(
              'settings.memory.v2.managerSeparateNote',
              'Management and read-only permissions are configured separately. To reassign an occupied PRBot, revoke it from its current project first.'
            )}
          </span>
        </V2Info>
        {error ? (
          <p role="alert" className="text-[12.5px] leading-4.5 text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    )
  }

  const normalFooter = (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="mr-auto"
        disabled={busy}
        onClick={() => {
          onOpenChange(false)
          onEditBanks(projectKey ?? '')
        }}
      >
        {t('settings.memory.v2.editBanksAction', 'Edit links')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => onOpenChange(false)}
      >
        {currentManagers.length > 0
          ? t('settings.memory.cancelAction', 'Cancel')
          : t('settings.memory.v2.continueLaterAction', 'Continue later')}
      </Button>
      <Button
        type="button"
        variant="theme-accent"
        size="sm"
        disabled={busy || !providerUsable || (selected.size === 0 && currentManagers.length === 0)}
        data-testid="v2-manager-save"
        onClick={() => void requestSave()}
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
        {selected.size === 0
          ? currentManagers.length > 0
            ? t('settings.memory.v2.revokeAuthAction', 'Revoke')
            : t('settings.memory.v2.confirmDesignateAction', 'Confirm designation')
          : currentManagers.length > 0
            ? t('settings.memory.v2.saveAuthAction', 'Save authorization')
            : t('settings.memory.v2.confirmDesignateAction', 'Confirm designation')}
      </Button>
    </>
  )

  const confirmFooter = (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => setConfirming(null)}
      >
        {t('settings.memory.cancelAction', 'Cancel')}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="destructive"
        disabled={busy}
        data-testid="v2-manager-confirm-revoke"
        onClick={() => {
          if (!confirming) {
            return
          }
          const { added, removed } = confirming
          setConfirming(null)
          void runSave(added, removed)
        }}
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
        {t('settings.memory.v2.confirmChangeAction', 'Confirm change')}
      </Button>
    </>
  )

  if (confirming) {
    return (
      <V2Modal
        open={open}
        onOpenChange={(next) => {
          if (!next && busy) {
            return
          }
          if (!next) {
            setConfirming(null)
          }
        }}
        busy={busy}
        widthClass="sm:max-w-[562px]"
        title={t(
          'settings.memory.v2.confirmManagerChangeTitle',
          'Change management authorization?'
        )}
        footer={confirmFooter}
      >
        <p className="text-[13px] leading-5 text-muted-foreground">
          {t(
            'settings.memory.v2.confirmManagerChangeBody',
            'This revokes {{names}}\'s management authorization for "{{name}}". Linked memory banks can still read project knowledge.',
            { names: confirmRemoved, name: kb?.name ?? projectKey ?? '' }
          )}
        </p>
      </V2Modal>
    )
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
      title={t('settings.memory.v2.managerPickerTitle', 'Designate manager PRBot')}
      titleHint={<FlowSteps step={3} />}
      footer={normalFooter}
    >
      {renderBody()}
    </V2Modal>
  )
}
