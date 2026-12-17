import { useContext } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { BotMemoryConfigEditor } from '@/components/settings/memory/BotMemoryConfigEditor'
import { openMemorySettings } from '@/components/settings/navigation/open-memory-settings'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsControlsOffContext } from './BotSettingsRows'

type UpdateBotFn = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

export function BotExternalMemoryPage({
  bot,
  update
}: {
  bot: Bot
  update: UpdateBotFn
}): React.JSX.Element {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const target = botTarget(bot)
  const openGlobalMemory = (): void => {
    openMemorySettings(target)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.bots.externalMemory.subtitle',
            'Configure native MEMORY.md and external memory plugins for this bot.'
          )}
        </p>
        <Button type="button" variant="outline" size="xs" onClick={openGlobalMemory}>
          {t('settings.bots.externalMemory.openGlobal', 'Open Memory Settings')}
          <ExternalLink className="size-3" />
        </Button>
      </div>

      <BotMemoryConfigEditor
        key={bot.id}
        bot={bot}
        target={target}
        update={update}
        disabled={controlsOff}
        showRecallTest
        onOpenGlobalMemory={openGlobalMemory}
      />
    </div>
  )
}
