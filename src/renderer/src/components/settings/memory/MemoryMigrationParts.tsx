import { Loader2, ShieldAlert } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  MemoryProviderMigrationConfirmResult,
  MemoryProviderMigrationPreviewResult,
  PublicMemoryProviderInfo
} from '../../../../../shared/memory-providers'
import { LocalizedBlockers, LocalizedCodeText } from './MemoryCodeLabel'
import {
  migrationFailureKindLabel,
  migrationPreviewStatusBadgeInfo,
  migrationResultStatusBadgeInfo
} from './memory-provider-status-presentation'

export function targetBankFor(
  bot: Bot | undefined,
  provider: PublicMemoryProviderInfo | undefined
): string | null {
  if (!bot) {
    return null
  }
  if (!provider || bot.externalMemory?.on !== true) {
    return null
  }
  if (bot.externalMemory.providerId !== provider.descriptor.id) {
    return null
  }
  const key =
    provider.descriptor.botConfigSchema.find((field) => field.uniquePerBot)?.key ?? 'bank_id'
  const value = bot.externalMemory.botConfig?.[key]
  return typeof value === 'string' ? value : null
}

export function MigrationPreviewResults({
  previews,
  selectedProvider,
  bots,
  confirmChecked,
  confirming,
  cancelling,
  readyCount,
  onConfirmCheckedChange,
  onConfirm,
  onCancel
}: {
  previews: MemoryProviderMigrationPreviewResult
  selectedProvider: PublicMemoryProviderInfo | undefined
  bots: readonly Bot[]
  confirmChecked: boolean
  confirming: boolean
  cancelling: boolean
  readyCount: number
  onConfirmCheckedChange: (checked: boolean) => void
  onConfirm: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const canCancel =
    readyCount > 0 || previews.bots.some((bot) => bot.blockers.includes('migration_incomplete'))
  return (
    <div className="space-y-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
      {!previews.supported ? (
        <p className="text-muted-foreground">
          {t(
            'settings.memory.migrationUnsupported',
            'This provider does not declare nativeMemoryMigration, so nothing was previewed.'
          )}
        </p>
      ) : (
        <>
          <ul className="space-y-2">
            {previews.bots.map((bot) => {
              const bank = targetBankFor(
                bots.find((entry) => entry.id === bot.botId),
                selectedProvider
              )
              const statusBadge = migrationPreviewStatusBadgeInfo(bot.status, t)
              return (
                <li key={bot.botId} className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{bot.botName}</span>
                    <Badge variant={statusBadge.variant} title={statusBadge.code}>
                      <LocalizedCodeText label={statusBadge.label} code={statusBadge.code} />
                    </Badge>
                    {bank ? (
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {t('settings.memory.migrationTargetBankLabel', 'Target bank')}: {bank}
                      </span>
                    ) : null}
                    <span className="text-muted-foreground">
                      {t(
                        'settings.memory.migrationSourceSummary',
                        '{{files}} file(s) · {{chars}} chars (source kept)',
                        { files: bot.source.totalFiles, chars: bot.source.totalChars }
                      )}
                    </span>
                  </div>
                  {bot.source.files.length > 0 ? (
                    <p className="font-mono text-[11px] text-muted-foreground">
                      {bot.source.files.map((file) => file.path).join(', ')}
                    </p>
                  ) : null}
                  {bot.blockers.length > 0 ? (
                    <p className="flex flex-wrap items-center gap-x-1.5 text-destructive">
                      <LocalizedBlockers blockers={bot.blockers} t={t} />
                    </p>
                  ) : null}
                  {bot.blockers.includes('migration_incomplete') ? (
                    <p className="text-muted-foreground">
                      {t(
                        'settings.memory.migrationIncompleteHint',
                        'Unfinished or unverified migration state blocks global takeover. Re-preview and confirm migration, or abandon the saved migration state.'
                      )}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
          {canCancel ? (
            <div className="space-y-2 border-t border-border/70 pt-2">
              {readyCount > 0 ? (
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={confirmChecked}
                    onChange={(event) => onConfirmCheckedChange(event.target.checked)}
                  />
                  <span>
                    {t(
                      'settings.memory.migrationConfirmLabel',
                      'I confirm importing the selected bots’ native memory into their external provider banks. Original files stay untouched.'
                    )}
                  </span>
                </label>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {readyCount > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={confirming || !confirmChecked}
                    onClick={onConfirm}
                  >
                    {confirming ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <ShieldAlert className="size-3" />
                    )}
                    {t('settings.memory.migrationConfirmAction', 'Confirm migration ({{count}})', {
                      count: readyCount
                    })}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={cancelling}
                  onClick={onCancel}
                >
                  {readyCount > 0
                    ? t('settings.memory.migrationCancelAction', 'Cancel preview')
                    : t('settings.memory.migrationAbandonAction', 'Abandon migration state')}
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}

export function MigrationConfirmResults({
  confirmResults
}: {
  confirmResults: MemoryProviderMigrationConfirmResult
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
      <p className="text-muted-foreground">
        {t(
          'settings.memory.migrationResultSummary',
          '{{migrated}} migrated · {{already}} already migrated · {{failed}} failed',
          {
            migrated: confirmResults.summary.migrated,
            already: confirmResults.summary.alreadyMigrated,
            failed: confirmResults.summary.failed
          }
        )}
      </p>
      <ul className="space-y-1.5">
        {confirmResults.results.map((result) => {
          const resultBadge = migrationResultStatusBadgeInfo(result.status, t)
          const failure =
            result.failureKind !== undefined
              ? migrationFailureKindLabel(result.failureKind, t)
              : null
          return (
            <li key={result.botId} className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">{result.botName}</span>
              <Badge variant={resultBadge.variant} title={resultBadge.code}>
                <LocalizedCodeText label={resultBadge.label} code={resultBadge.code} />
              </Badge>
              {typeof result.filesImported === 'number' ? (
                <span className="text-muted-foreground">
                  {t(
                    'settings.memory.migrationImportedCount',
                    '{{files}} file(s) · {{chars}} chars imported',
                    { files: result.filesImported, chars: result.charsImported ?? 0 }
                  )}
                </span>
              ) : null}
              {result.recallVerification ? (
                <Badge variant={result.recallVerification.verified ? 'success' : 'destructive'}>
                  {result.recallVerification.verified
                    ? t('settings.memory.migrationRecallVerified', 'Recall verified')
                    : t('settings.memory.migrationRecallUnverified', 'Recall not verified')}
                </Badge>
              ) : null}
              {failure ? (
                <span className="text-destructive" title={failure.code}>
                  <LocalizedCodeText label={failure.label} code={failure.code} />
                </span>
              ) : null}
              {result.message ? (
                <span className="text-muted-foreground">{result.message}</span>
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
