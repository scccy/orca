import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import { BotAvatar } from '@/components/bots/BotAvatar'
import type { Bot } from '../../../../../../shared/bot-types'
import type { MemoryProviderPrBotProject } from '../../../../../../shared/memory-providers'
import { V2Tag } from './memory-v2-ui'

export function ManagerPickerList({
  bots,
  occupiedBy,
  selected,
  currentManagers,
  projectNameFor,
  busy,
  onToggle
}: {
  bots: readonly Bot[]
  occupiedBy: ReadonlyMap<string, MemoryProviderPrBotProject>
  selected: ReadonlySet<string>
  currentManagers: readonly MemoryProviderPrBotProject[]
  projectNameFor: (entry: MemoryProviderPrBotProject) => string
  busy: boolean
  onToggle: (botId: string, checked: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (bots.length === 0) {
    return (
      <div className="overflow-hidden rounded-[11px] border border-border bg-card">
        <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">
          {t('settings.memory.v2.managerNoBots', 'No bots on this host yet.')}
        </p>
      </div>
    )
  }
  return (
    <div className="overflow-hidden rounded-[11px] border border-border bg-card">
      {bots.map((bot, index) => {
        const occupied = occupiedBy.get(bot.id)
        const checked = selected.has(bot.id)
        const current = currentManagers.some((entry) => entry.botId === bot.id)
        return (
          <label
            key={bot.id}
            className={`flex items-center gap-2.5 px-3.5 py-2.5 ${
              index > 0 ? 'border-t border-border ' : ''
            }${
              occupied && !current
                ? 'cursor-not-allowed bg-muted/40 text-muted-foreground'
                : 'cursor-pointer hover:bg-muted/40 '
            }${checked && !occupied ? 'bg-ai-action-accent/5' : ''}`}
          >
            <Checkbox
              checked={checked}
              disabled={Boolean(occupied) || busy}
              aria-label={bot.name || bot.id}
              onCheckedChange={(next) => onToggle(bot.id, next === true)}
            />
            <BotAvatar bot={bot} className="size-[32px] shrink-0 rounded-[10px]" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-foreground">
                {bot.name || bot.id}
              </p>
              {occupied ? (
                <p className="mt-0.5 text-[12px] leading-4 text-muted-foreground">
                  {t('settings.memory.v2.managerOccupiedBy', 'Manages "{{name}}"', {
                    name: projectNameFor(occupied)
                  })}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {occupied ? (
                <V2Tag tone="neutral">
                  {t('settings.memory.v2.managerOccupiedTag', 'Occupied')}
                </V2Tag>
              ) : null}
              {current ? (
                <V2Tag tone="ok">
                  {t('settings.memory.v2.managerCurrentTag', 'Current manager')}
                </V2Tag>
              ) : null}
            </div>
          </label>
        )
      })}
    </div>
  )
}
