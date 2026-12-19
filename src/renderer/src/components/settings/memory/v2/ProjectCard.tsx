import { BookOpen, Check, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { SharedKnowledgeProjectKbInfo } from '../../../../../../shared/memory-providers'
import type { ProjectStatus } from './memory-v2-helpers'
import { V2Panel, V2Tag } from './memory-v2-ui'

function formatSyncTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  return new Intl.DateTimeFormat(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date)
}

export function ProjectCard({
  kb,
  status,
  summary,
  bankCount,
  hasLinks,
  unavailable,
  managerNames,
  providerUsable,
  syncing,
  onSync,
  onOpenBanks,
  onOpenManagers,
  onOpenBotsPage
}: {
  kb: SharedKnowledgeProjectKbInfo
  status: ProjectStatus
  summary: string
  bankCount: number
  hasLinks: boolean
  unavailable: number
  managerNames: string[]
  providerUsable: boolean
  syncing: boolean
  onSync: () => void
  onOpenBanks: () => void
  onOpenManagers: () => void
  onOpenBotsPage: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const hasBanks = hasLinks
  const done = status === 'configured'
  const statusLabel =
    status === 'configured'
      ? t('settings.memory.v2.projectStatusConfigured', 'Configured')
      : status === 'needsManagers'
        ? t('settings.memory.v2.projectStatusNeedsManagers', 'Needs manager PRBot')
        : t('settings.memory.v2.projectStatusNeedsBanks', 'Needs memory banks')
  return (
    <V2Panel className="mb-3.5 overflow-hidden" data-testid={`v2-project-card-${kb.projectKey}`}>
      <section>
        <div className="flex flex-wrap items-center gap-3.5 border-b border-border bg-muted/40 px-5 py-4">
          <span className="inline-flex size-[37px] shrink-0 items-center justify-center rounded-[10px] bg-ai-action-accent/10 v2-accent-ink">
            <BookOpen className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[16px] leading-6 font-semibold break-words text-foreground">
                {kb.name}
              </h3>
              <V2Tag tone={done ? 'ok' : 'wait'}>{statusLabel}</V2Tag>
            </div>
            <p className="mt-0.5 text-[11.5px] text-muted-foreground">
              <span className="font-mono">{kb.projectKey}</span>
              {' · '}
              {kb.lastSyncedAt
                ? t('settings.memory.v2.syncedAt', 'Synced {{time}}', {
                    time: formatSyncTime(kb.lastSyncedAt)
                  })
                : t('settings.memory.v2.notSynced', 'Not synced yet')}
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!providerUsable || syncing}
              data-testid={`v2-project-sync-${kb.projectKey}`}
              onClick={onSync}
            >
              <RefreshCw className={syncing ? 'size-3.5 animate-spin' : 'size-3.5'} />
              {syncing
                ? t('settings.memory.v2.syncingAction', 'Syncing…')
                : t('settings.memory.v2.syncAction', 'Sync')}
            </Button>
            {!done ? (
              <Button
                type="button"
                variant="theme-accent"
                size="xs"
                disabled={!providerUsable}
                data-testid={`v2-project-primary-${kb.projectKey}`}
                onClick={status === 'needsBanks' ? onOpenBanks : onOpenManagers}
              >
                {status === 'needsBanks'
                  ? t('settings.memory.v2.linkBanksAction', 'Link memory banks')
                  : t('settings.memory.v2.designatePrBotAction', 'Designate PRBot')}
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-start gap-3.5 border-b border-border px-5 py-4">
          <span
            className={`inline-flex size-[22px] shrink-0 items-center justify-center rounded-full border text-[12px] font-semibold ${
              hasBanks
                ? 'border-transparent bg-status-success-background text-status-success'
                : 'border-border bg-muted/60 text-muted-foreground'
            }`}
            aria-hidden="true"
          >
            {hasBanks ? <Check className="size-3.5" /> : 2}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[13.5px] leading-5 font-semibold text-foreground">
                {t('settings.memory.v2.projectBanksHeading', 'Bot memory banks')}
                {hasBanks
                  ? ` · ${t('settings.memory.v2.banksCount', '{{count}}', {
                      count: bankCount
                    })}`
                  : ''}
              </h3>
              <V2Tag tone="neutral">L3 {t('settings.memory.v2.readOnlyTag', 'Read-only')}</V2Tag>
            </div>
            <p
              className={`mt-1 text-[13px] leading-5 ${
                hasBanks ? 'font-medium text-foreground' : 'text-muted-foreground'
              }`}
            >
              {hasBanks
                ? summary
                : t(
                    'settings.memory.v2.projectBanksEmpty',
                    'Select one or more memory banks to share project knowledge.'
                  )}
            </p>
            {unavailable > 0 && providerUsable ? (
              <p className="mt-0.5 text-[13px] leading-5 text-status-warning-text">
                {t(
                  'settings.memory.v2.projectBanksUnavailable',
                  '{{count}} banks currently have no ready bot.',
                  { count: unavailable }
                )}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasBanks ? (
              <Button type="button" variant="theme-accent-link" size="xs" onClick={onOpenBotsPage}>
                {t('settings.memory.v2.viewBotsAction', 'View bots')}
              </Button>
            ) : null}
            {hasBanks ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={!providerUsable}
                data-testid={`v2-project-edit-${kb.projectKey}`}
                onClick={onOpenBanks}
              >
                {t('settings.memory.v2.editAction', 'Edit')}
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-start gap-3.5 px-5 py-4">
          <span
            className={`inline-flex size-[22px] shrink-0 items-center justify-center rounded-full border text-[12px] font-semibold ${
              done
                ? 'border-transparent bg-status-success-background text-status-success'
                : 'border-border bg-muted/60 text-muted-foreground'
            }`}
            aria-hidden="true"
          >
            {done ? <Check className="size-3.5" /> : 3}
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-[13.5px] leading-5 font-semibold text-foreground">
              {t('settings.memory.v2.projectManagersHeading', 'Manager PRBot')}
            </h3>
            <p
              className={`mt-1 text-[13px] leading-5 ${
                done ? 'font-medium text-foreground' : 'text-muted-foreground'
              }`}
            >
              {done
                ? managerNames.join('、')
                : hasBanks
                  ? t('settings.memory.v2.projectManagersEmpty', 'No manager PRBot designated yet.')
                  : t(
                      'settings.memory.v2.projectManagersAfterBanks',
                      'Available after linking memory banks.'
                    )}
            </p>
          </div>
          {done ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!providerUsable}
              data-testid={`v2-project-manage-auth-${kb.projectKey}`}
              onClick={onOpenManagers}
            >
              {t('settings.memory.v2.manageAuthAction', 'Manage authorization')}
            </Button>
          ) : null}
        </div>
      </section>
    </V2Panel>
  )
}
