import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type { Bot } from '../../../../../shared/bot-types'

export function MemoryPluginOnboardingPanel({
  providerId,
  eligibleBots,
  boundElsewhereBots,
  selected,
  initializing,
  onToggleBot,
  onConfirm,
  onCancel
}: {
  providerId: string
  eligibleBots: readonly Bot[]
  boundElsewhereBots: readonly Bot[]
  selected: readonly string[]
  initializing: boolean
  onToggleBot: (botId: string) => void
  onConfirm: (selectedIds: readonly string[]) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-2.5 ml-6 space-y-3 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
      <p className="text-muted-foreground">
        {t(
          'settings.memory.onboardingDescription',
          'Select the bots to authorize for this provider. Only the bots you check here are initialized and switched to external memory; other bots and bots bound to another provider stay unchanged.'
        )}
      </p>
      {eligibleBots.length === 0 ? (
        <p className="text-muted-foreground">
          {t(
            'settings.memory.onboardingNoEligibleBots',
            'No bots can be selected for this provider.'
          )}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {eligibleBots.map((bot) => {
            const alreadyAuthorized =
              bot.externalMemory?.on === true && bot.externalMemory.providerId === providerId
            return (
              <li key={bot.id}>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={selected.includes(bot.id)}
                    onChange={() => onToggleBot(bot.id)}
                  />
                  <span className="font-medium text-foreground">{bot.name}</span>
                  <span className="text-muted-foreground">
                    {alreadyAuthorized
                      ? t('settings.memory.onboardingAlreadyAuthorizedBadge', 'Already authorized')
                      : t('settings.memory.onboardingNotAuthorizedBadge', 'Not authorized')}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
      {boundElsewhereBots.length > 0 ? (
        <p className="text-muted-foreground">
          {t(
            'settings.memory.onboardingBoundElsewhereHint',
            'Not selectable — bound to another provider: {{names}}',
            { names: boundElsewhereBots.map((bot) => bot.name).join(', ') }
          )}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={initializing || selected.length === 0}
          onClick={() => onConfirm(selected)}
        >
          {t(
            'settings.memory.onboardingConfirmAction',
            'Authorize and initialize selected ({{count}})',
            { count: selected.length }
          )}
        </Button>
        <Button type="button" variant="ghost" size="xs" disabled={initializing} onClick={onCancel}>
          {t('settings.memory.cancelAction', 'Cancel')}
        </Button>
      </div>
    </div>
  )
}
