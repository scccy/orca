import { AlertTriangle, Loader2, ShieldAlert } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { LocalizedBlockers } from './MemoryCodeLabel'
import { migrationStateLabel } from './memory-provider-status-presentation'
import { useMemoryGlobalTakeover } from './memory-takeover-state'

type MemoryGlobalTakeoverSectionProps = {
  target: RuntimeClientTarget
}

export function MemoryGlobalTakeoverSection({
  target
}: MemoryGlobalTakeoverSectionProps): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRuntimeTargetHostId(target)
  const state = useMemoryGlobalTakeover(target, hostId)
  const { takeover } = state
  const active = takeover?.active === true
  const canToggle =
    state.confirm && !state.busy && (active || (takeover !== null && takeover.canEnable))
  const needsMigrationAction =
    takeover?.bots.some((bot) => bot.blockers.includes('migration_incomplete')) === true

  return (
    <SettingsGroup
      title={t('settings.memory.takeoverTitle', 'Global external memory takeover')}
      description={t(
        'settings.memory.takeoverDescription',
        'When every bot is ready, you can explicitly switch all bots to their external memory. New sessions then stop injecting, writing, and tidying native memory files; the files stay on disk and bots keep their SOUL and workflows.'
      )}
    >
      <div className="space-y-3 py-2 text-xs">
        {state.error ? (
          <p role="alert" className="text-destructive">
            {state.error}
          </p>
        ) : null}
        {state.loading ? (
          <p role="status" className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="size-3 animate-spin" />
            {t('settings.memory.takeoverLoading', 'Checking bot readiness…')}
          </p>
        ) : null}
        {takeover ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <ShieldAlert className="size-4 text-muted-foreground" />
              <Badge variant={active ? 'success' : 'compactMuted'}>
                {active
                  ? t('settings.memory.takeoverActiveBadge', 'Takeover active')
                  : t('settings.memory.takeoverInactiveBadge', 'Native memory active')}
              </Badge>
              {takeover.blockers.length > 0 ? (
                <span className="flex flex-wrap items-center gap-1 text-destructive">
                  <AlertTriangle className="size-3" />
                  <LocalizedBlockers blockers={takeover.blockers} t={t} />
                </span>
              ) : null}
            </div>
            <ul className="space-y-1.5">
              {takeover.bots.map((bot) => {
                const migration = migrationStateLabel(bot.migration, t)
                return (
                  <li key={bot.botId} className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">{bot.botName}</span>
                    <Badge variant={bot.ready ? 'success' : 'warning'}>
                      {bot.ready
                        ? t('settings.memory.takeoverBotReady', 'Ready')
                        : t('settings.memory.takeoverBotNotReady', 'Not ready')}
                    </Badge>
                    <span className="text-muted-foreground" title={migration.code}>
                      <span>
                        {t('settings.memory.takeoverMigrationState', 'Migration: {{state}}', {
                          state: migration.label
                        })}
                      </span>
                      <span className="sr-only">{migration.code}</span>
                    </span>
                    {bot.blockers.length > 0 ? (
                      <span className="flex flex-wrap items-center gap-x-1.5 text-destructive">
                        <LocalizedBlockers blockers={bot.blockers} t={t} />
                      </span>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {needsMigrationAction ? (
              <p className="text-muted-foreground">
                {t(
                  'settings.memory.takeoverMigrationIncompleteHint',
                  'Some bots have unfinished or unverified migration state. Re-preview and confirm migration, or abandon the saved migration state, then retry.'
                )}
              </p>
            ) : null}
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={state.confirm}
                onChange={(event) => state.setConfirm(event.target.checked)}
              />
              <span>
                {active
                  ? t(
                      'settings.memory.takeoverDisableConfirmLabel',
                      'I confirm turning off global takeover and returning bots to native memory.'
                    )
                  : t(
                      'settings.memory.takeoverEnableConfirmLabel',
                      'I confirm switching every bot to its external memory. Migration is optional unless you choose it above.'
                    )}
              </span>
            </label>
            <Button
              type="button"
              variant={active ? 'outline' : 'default'}
              size="xs"
              disabled={!canToggle}
              onClick={() => void state.toggle(!active)}
            >
              {state.busy ? <Loader2 className="size-3 animate-spin" /> : null}
              {active
                ? t('settings.memory.takeoverDisableAction', 'Disable global takeover')
                : t('settings.memory.takeoverEnableAction', 'Enable global takeover')}
            </Button>
          </>
        ) : null}
      </div>
    </SettingsGroup>
  )
}
