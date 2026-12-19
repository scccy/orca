import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { MemoryV2Data } from './use-memory-v2-data'
import { BANK_PICKER_PAGE_SIZE, botReadiness, paginate } from './memory-v2-helpers'
import { buildBankEntries } from './memory-v2-banks'
import { V2Info, V2Modal, V2Tag } from './memory-v2-ui'
import { useBankPickerSave } from './use-bank-picker-save'
import { BankList, BankPager, FlowSteps, ProjectHint, ReadbackNotice } from './ProjectFlowShared'
import { BankUnlinkConfirm } from './BankUnlinkConfirm'

export function BankPickerDialog({
  open,
  onOpenChange,
  data,
  projectKey,
  onEditManagers,
  onOpenBotsPage
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  data: MemoryV2Data
  projectKey: string | null
  onEditManagers: (projectKey: string) => void
  onOpenBotsPage: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const kb = projectKey
    ? data.projectKbs.find((entry) => entry.projectKey === projectKey)
    : undefined
  const provider = data.provider
  const providerUsable = Boolean(
    provider?.enabled && provider.descriptor.capabilities.sharedKnowledgeBase
  )

  const readinessByBot = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const bot of data.bots) {
      const botProvider =
        data.providers.find((entry) => entry.descriptor.id === bot.externalMemory?.providerId) ??
        provider
      const result = botReadiness(bot, botProvider, data.botSecrets[bot.id])
      map.set(bot.id, result.ready)
    }
    return map
  }, [data.botSecrets, data.bots, data.providers, provider])

  const entries = useMemo(
    () => buildBankEntries(data.bots, provider, kb?.linkedBotIds ?? [], readinessByBot),
    [kb?.linkedBotIds, data.bots, provider, readinessByBot]
  )

  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [onlyPicks, setOnlyPicks] = useState(false)
  const [page, setPage] = useState(1)
  const initializedFor = useRef<string | null>(null)

  // Reset staging only when the dialog opens for a (new) project; later refreshes keep the draft.
  useEffect(() => {
    if (!open) {
      initializedFor.current = null
      return
    }
    const key = projectKey ?? ''
    if (initializedFor.current === key) {
      return
    }
    initializedFor.current = key
    const existingBanks = entries
      .filter((entry) => entry.existing && entry.selectable)
      .map((entry) => entry.key)
    setPicked(new Set(existingBanks))
    setQuery('')
    setOnlyPicks(false)
    setPage(1)
  }, [entries, open, projectKey])

  useEffect(() => {
    if (!open) {
      return
    }
    setQuery('')
    setOnlyPicks(false)
    setPage(1)
  }, [projectKey, open])

  const searchText = query.trim().toLowerCase()
  const filtered = useMemo(
    () =>
      entries.filter((entry) => {
        if (onlyPicks && !picked.has(entry.key)) {
          return false
        }
        if (!searchText) {
          return true
        }
        return (
          (entry.bankId ?? '').toLowerCase().includes(searchText) ||
          entry.botNames.some((name) => name.toLowerCase().includes(searchText)) ||
          entry.botIds.some((id) => id.toLowerCase().includes(searchText))
        )
      }),
    [entries, onlyPicks, picked, searchText]
  )
  const paged = paginate(filtered, page, BANK_PICKER_PAGE_SIZE)

  useEffect(() => {
    if (paged.page !== page) {
      setPage(paged.page)
    }
  }, [paged.page, page])

  const existingSet = useMemo(
    () =>
      new Set(
        entries.filter((entry) => entry.existing && entry.selectable).map((entry) => entry.key)
      ),
    [entries]
  )
  const managers = useMemo(
    () => data.prBots.filter((entry) => entry.projectKey === projectKey),
    [data.prBots, projectKey]
  )
  const save = useBankPickerSave({
    data,
    kb,
    provider,
    entries,
    picked,
    existingSet,
    readinessByBot,
    managers,
    t,
    onAdvanceToManagers: onEditManagers,
    onClose: () => onOpenChange(false)
  })
  const hasExisting = (kb?.linkedBotIds.length ?? 0) > 0 || existingSet.size > 0
  const unlinkAll = picked.size === 0 && hasExisting

  const toggle = (key: string, checked: boolean): void => {
    const entry = entries.find((candidate) => candidate.key === key)
    if (!entry?.selectable) {
      return
    }
    save.clearError()
    setPicked((prev) => {
      const next = new Set(prev)
      if (checked) {
        next.add(key)
      } else {
        next.delete(key)
      }
      return next
    })
  }

  const emptyMessage =
    onlyPicks && picked.size === 0
      ? t('settings.memory.v2.bankPickerNonePicked', 'No memory banks selected yet')
      : searchText
        ? t('settings.memory.v2.bankPickerNoMatch', 'No matching memory banks')
        : t('settings.memory.v2.bankPickerEmpty', 'No memory banks available to link')

  const readbackPending = !kb

  return (
    <V2Modal
      open={open}
      onOpenChange={(next) => {
        if (!next && save.confirmUnlink) {
          save.setConfirmUnlink(false)
          return
        }
        if (!next) {
          save.setConfirmUnlink(false)
        }
        onOpenChange(next)
      }}
      widthClass="sm:max-w-[562px]"
      title={
        save.confirmUnlink
          ? t('settings.memory.v2.unlinkAllConfirmTitle', 'Unlink all memory-bank associations?')
          : t('settings.memory.v2.bankPickerTitle', 'Link bot memory banks')
      }
      titleHint={
        <div className="space-y-2">
          <FlowSteps step={2} />
          {kb ? <ProjectHint name={kb.name} projectKey={kb.projectKey} /> : null}
        </div>
      }
      footer={
        save.confirmUnlink ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mr-auto"
              disabled={save.busy}
              onClick={() => save.setConfirmUnlink(false)}
            >
              {t('settings.memory.cancelAction', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={save.busy}
              data-testid="v2-bank-unlink-confirm"
              onClick={save.confirmUnlinkNow}
            >
              {managers.length > 0
                ? t(
                    'settings.memory.v2.unlinkAllAndRevokeAction',
                    'Unlink and revoke authorization'
                  )
                : t('settings.memory.v2.unlinkAllConfirmAction', 'Confirm unlink')}
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mr-auto"
              disabled={save.busy}
              onClick={() => onOpenChange(false)}
            >
              {hasExisting
                ? t('settings.memory.cancelAction', 'Cancel')
                : t('settings.memory.v2.continueLaterAction', 'Continue later')}
            </Button>
            <Button
              type="button"
              variant={unlinkAll ? 'outline' : 'theme-accent'}
              size="sm"
              disabled={!save.canSubmit}
              data-testid="v2-bank-save"
              onClick={save.submit}
            >
              {unlinkAll
                ? t('settings.memory.v2.unlinkAllAction', 'Unlink all')
                : t('settings.memory.v2.saveBanksAction', 'Save links')}
            </Button>
          </>
        )
      }
    >
      {save.confirmUnlink ? (
        <BankUnlinkConfirm
          save={save}
          kbName={kb?.name}
          projectKey={projectKey}
          managers={managers}
          bots={data.bots}
          t={t}
        />
      ) : readbackPending ? (
        <ReadbackNotice
          loading={data.projectKbsLoading}
          error={data.projectKbsError}
          onRetry={() => void data.refreshProjects()}
        />
      ) : !providerUsable ? (
        <V2Info tone="warn">
          {t(
            'settings.memory.v2.kbProviderDisabled',
            'The shared knowledge base plugin is disabled. Enable it to continue configuring.'
          )}
        </V2Info>
      ) : (
        <div className="space-y-3.5">
          <p className="text-[13px] leading-5 text-muted-foreground">
            {t(
              'settings.memory.v2.bankPickerRole',
              'Multiple selection. After linking, bots using these memory banks can only read project knowledge.'
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Input
                id="v2-bank-search"
                value={query}
                aria-label={t('settings.memory.v2.bankSearchAria', 'Search bots or memory banks')}
                placeholder={t(
                  'settings.memory.v2.bankSearchPlaceholder',
                  'Search bots or memory banks'
                )}
                className="h-8"
                onChange={(event) => {
                  setQuery(event.target.value)
                  setPage(1)
                }}
              />
            </div>
            <Button
              type="button"
              variant={onlyPicks ? 'secondary' : 'outline'}
              size="sm"
              aria-pressed={onlyPicks}
              onClick={() => {
                setOnlyPicks((value) => !value)
                setPage(1)
              }}
            >
              {t('settings.memory.v2.onlyPickedAction', 'Selected only')}
            </Button>
            <span
              className="text-[12.5px] text-muted-foreground tabular-nums"
              aria-live="polite"
              data-testid="v2-bank-picked-count"
            >
              {t('settings.memory.v2.pickedCount', '{{count}} selected', { count: picked.size })}
            </span>
            {save.dirty ? (
              <V2Tag tone="wait" className="ml-auto">
                {t('settings.memory.v2.stagedUnsavedTag', 'Unsaved')}
              </V2Tag>
            ) : null}
          </div>

          {paged.items.length === 0 ? (
            <div className="rounded-[11px] border border-border bg-card px-4 py-8 text-center">
              <p className="text-[13px] text-muted-foreground">{emptyMessage}</p>
              <div className="mt-3">
                {searchText || onlyPicks ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setQuery('')
                      setOnlyPicks(false)
                      setPage(1)
                    }}
                  >
                    {t('settings.memory.v2.showAllAction', 'Show all')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      onOpenChange(false)
                      onOpenBotsPage()
                    }}
                  >
                    {t('settings.memory.v2.goConnectBotsAction', 'Connect bots')}
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <BankList entries={paged.items} picked={picked} onToggle={toggle} bots={data.bots} />
          )}

          <BankPager
            total={filtered.length}
            page={paged.page}
            pages={paged.pages}
            pageSize={BANK_PICKER_PAGE_SIZE}
            onPage={setPage}
          />

          {save.error ? (
            <V2Info tone="warn">
              <p role="alert" className="break-words" data-testid="v2-bank-save-error">
                {save.error}
              </p>
            </V2Info>
          ) : null}

          {save.dirty ? (
            <V2Info className="text-[12.5px] leading-5">
              <p data-testid="v2-bank-staged-detail">
                {t(
                  'settings.memory.v2.bankPendingDetail',
                  '{{added}} memory bank(s) to link, {{removed}} to unlink. Changes take effect after saving.',
                  { added: save.addedCount, removed: save.removedCount }
                )}
              </p>
            </V2Info>
          ) : null}

          <p className="text-[12px] leading-4 text-muted-foreground">
            {t(
              'settings.memory.v2.bankPickerNote',
              'Only connected memory banks and existing links are shown. Configure unconnected bots in Bot memory.'
            )}
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onEditManagers(projectKey ?? '')}
            >
              {t('settings.memory.v2.designatePrBotAction', 'Designate PRBot')}
            </Button>
          </div>
        </div>
      )}
    </V2Modal>
  )
}
