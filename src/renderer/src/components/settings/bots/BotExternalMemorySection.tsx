// Settings › Bots › External memory: the bot's switch and the MCP server its memory would live in,
// instead of its own MEMORY.md. Nothing connects yet; the page only saves the choice.
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'
import {
  BotExternalMemoryFields,
  BotExternalMemoryNotConnected,
  useBotMemoryServers
} from './BotExternalMemoryFields'

export function BotExternalMemorySection({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const { servers } = useBotMemoryServers(bot)
  return (
    <section className="space-y-4">
      <SettingsSubsectionHeader
        title={t('settings.bots.externalMemory.title', 'External memory')}
        description={t(
          'settings.bots.externalMemory.description',
          'Let this bot keep its memory in an MCP server instead of its own MEMORY.md.'
        )}
      />
      <BotExternalMemoryFields bot={bot} servers={servers} update={update} />
      <BotExternalMemoryNotConnected />
    </section>
  )
}
