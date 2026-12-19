import { Fragment } from 'react'
import { Check, ChevronLeft, ChevronRight, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import { BotAvatar } from '@/components/bots/BotAvatar'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BankEntry } from './memory-v2-banks'
import { V2Info, V2Tag } from './memory-v2-ui'
import { MemoryFolderIcon } from './memory-v2-arts'

export function FlowSteps({ step }: { step: 1 | 2 | 3 }): React.JSX.Element {
  const t = useTranslate()
  const labels = [
    t('settings.memory.v2.stepCreate', 'Create knowledge base'),
    t('settings.memory.v2.stepBanks', 'Link memory banks'),
    t('settings.memory.v2.stepManagers', 'Designate PRBot')
  ]
  return (
    <div
      className="mt-1 flex items-center gap-2 text-[12px] leading-4"
      aria-label={t('settings.memory.v2.flowProgress', 'Setup progress')}
    >
      {labels.map((label, index) => {
        const number = index + 1
        const done = number < step
        const here = number === step
        return (
          <Fragment key={label}>
            {index > 0 ? (
              <span className="h-px min-w-3 flex-1 bg-border" aria-hidden="true" />
            ) : null}
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 ${
                here ? 'font-medium text-foreground' : 'text-muted-foreground'
              }`}
              aria-current={here ? 'step' : undefined}
            >
              <span
                className={`inline-flex size-[23px] items-center justify-center rounded-full border text-[11px] font-semibold ${
                  done
                    ? 'border-transparent bg-status-success-background text-status-success'
                    : here
                      ? 'border-transparent bg-ai-action-accent text-primary-foreground'
                      : 'border-border bg-muted/60 text-muted-foreground'
                }`}
              >
                {done ? <Check className="size-3" /> : number}
              </span>
              {label}
            </span>
          </Fragment>
        )
      })}
    </div>
  )
}

export function ProjectHint({
  name,
  projectKey
}: {
  name: string
  projectKey: string
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted-foreground">
      <MemoryFolderIcon size={14} />
      <span className="font-medium text-foreground">{name}</span>
      <span aria-hidden="true">·</span>
      <span className="font-mono text-[12px]">{projectKey}</span>
    </div>
  )
}

export function ReadbackNotice({
  loading,
  error,
  onRetry
}: {
  loading: boolean
  error: string | null
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (loading) {
    return (
      <div className="flex items-center gap-2 py-6 text-[13px] text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t('settings.memory.v2.readingState', 'Loading the latest state…')}
      </div>
    )
  }
  return (
    <div className="space-y-3 py-4">
      <V2Info tone="warn">
        {error
          ? t(
              'settings.memory.v2.readbackFailed',
              'Failed to load project knowledge bases: {{reason}}',
              {
                reason: error
              }
            )
          : t(
              'settings.memory.v2.projectNotReadBack',
              "This project's knowledge base could not be read back from the server yet. Refresh and try again, or return to the list."
            )}
      </V2Info>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw className="size-3.5" />
        {t('settings.memory.refresh', 'Refresh')}
      </Button>
    </div>
  )
}

export function BankList({
  entries,
  picked,
  onToggle,
  bots
}: {
  entries: BankEntry[]
  picked: Set<string>
  onToggle: (key: string, checked: boolean) => void
  bots: readonly Bot[]
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="overflow-hidden rounded-[11px] border border-border bg-card">
      {entries.map((entry, index) => {
        const checked = picked.has(entry.key)
        const bot = entry.botIds[0]
          ? bots.find((candidate) => candidate.id === entry.botIds[0])
          : undefined
        return (
          <label
            key={entry.key}
            data-testid={`v2-bank-row-${entry.bankId ?? entry.botIds[0] ?? 'unresolved'}`}
            className={`flex items-center gap-2.5 px-3.5 py-2.5 ${
              entry.selectable ? 'cursor-pointer' : 'cursor-default'
            } ${index > 0 ? 'border-t border-border ' : ''}${
              checked ? 'bg-ai-action-accent/5' : entry.selectable ? 'hover:bg-muted/40' : ''
            }`}
          >
            <Checkbox
              checked={checked}
              disabled={!entry.selectable}
              aria-label={entry.bankId ?? entry.botNames.join('、')}
              onCheckedChange={(next) => onToggle(entry.key, next === true)}
            />
            {bot ? (
              <BotAvatar bot={bot} className="size-[31px] shrink-0 rounded-[10px]" />
            ) : (
              <span className="inline-flex size-[31px] shrink-0 items-center justify-center rounded-[10px] bg-muted text-muted-foreground">
                <MemoryFolderIcon size={18} />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-foreground">
                {entry.botNames.length > 0
                  ? entry.botNames.join('、')
                  : t('settings.memory.v2.bankPickerNoOwner', 'No bots using this bank')}
              </p>
              <p
                className={`truncate text-[11.5px] text-muted-foreground ${
                  entry.bankId ? 'font-mono' : ''
                }`}
              >
                {entry.bankId ??
                  t(
                    'settings.memory.v2.bankIdUnavailable',
                    'Bank ID unavailable for this linked bot'
                  )}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {!entry.ready ? (
                <V2Tag tone="wait">
                  {t('settings.memory.v2.bankUnavailableTag', 'Unavailable')}
                </V2Tag>
              ) : null}
              {entry.shared ? (
                <V2Tag tone="neutral">{t('settings.memory.v2.bankSharedTag', 'Shared bank')}</V2Tag>
              ) : null}
            </div>
          </label>
        )
      })}
    </div>
  )
}

export function BankPager({
  total,
  page,
  pages,
  pageSize,
  onPage
}: {
  total: number
  page: number
  pages: number
  pageSize: number
  onPage: (page: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (total === 0) {
    return (
      <div className="text-[12px] text-muted-foreground" aria-live="polite">
        {t('settings.memory.v2.bankTotalZero', '0 banks')}
      </div>
    )
  }
  const start = (page - 1) * pageSize + 1
  const end = Math.min(total, page * pageSize)
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-muted-foreground">
      <span aria-live="polite" className="tabular-nums">
        {start}–{end} / {t('settings.memory.v2.bankTotal', '{{count}} banks', { count: total })}
      </span>
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('settings.memory.v2.prevPage', 'Previous page')}
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft className="size-4" />
        </Button>
        {Array.from({ length: pages }, (_, index) => index + 1).map((number) => (
          <Button
            key={number}
            type="button"
            variant={number === page ? 'secondary' : 'ghost'}
            size="icon-toolbar"
            aria-label={t('settings.memory.v2.pageNumber', 'Page {{page}}', { page: number })}
            aria-current={number === page ? 'page' : undefined}
            onClick={() => onPage(number)}
          >
            <span className="text-xs tabular-nums">{number}</span>
          </Button>
        ))}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('settings.memory.v2.nextPage', 'Next page')}
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
        >
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </div>
  )
}
