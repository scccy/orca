// Settings › AI capabilities › Memory systems: pick a bot, then the MCP server its memory would live
// in. The servers are the bot's own, as its Tools page lists them; nothing connects yet.
import { useState } from 'react'
import { toast } from 'sonner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot, useBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { botAgentLabel } from '../../bots/bot-presentation'
import {
  BotExternalMemoryFields,
  BotExternalMemoryNotConnected,
  useBotMemoryServers
} from '../bots/BotExternalMemoryFields'

function BotMemorySettings({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const { servers } = useBotMemoryServers(bot)
  const update = async (updates: BotUpdateParams['updates']): Promise<Bot | null> => {
    try {
      return await updateBot({ id: bot.id, hostId: bot.hostId }, updates)
    } catch (error) {
      toast.error(
        t('settings.memorySystems.botSaveFailed', 'Couldn’t save {{name}}’s memory settings.', {
          name: bot.name
        }),
        { description: error instanceof Error ? error.message : String(error) }
      )
      return null
    }
  }
  return (
    <div className="space-y-3">
      {/* Keyed by bot, so one bot's pick never lands on the next. */}
      <BotExternalMemoryFields
        key={`${bot.hostId}:${bot.id}`}
        bot={bot}
        servers={servers}
        update={update}
      />
      <BotExternalMemoryNotConnected />
    </div>
  )
}

export function MemorySystemsPane(): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots()
  const [pickedId, setPickedId] = useState<string | null>(null)
  // A bot deleted elsewhere falls back to the first rather than showing an empty page.
  const bot = bots.find((entry) => entry.id === pickedId) ?? bots[0]
  return (
    <SettingsGroup
      title={t('settings.memorySystems.forBot.title', 'This bot')}
      description={t(
        'settings.memorySystems.forBot.description',
        'Pick a bot, then the MCP server its memory lives in instead of its own MEMORY.md.'
      )}
      bodyClassName="py-4"
    >
      {bot ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Select value={bot.id} onValueChange={setPickedId}>
              <SelectTrigger
                size="sm"
                className="w-64 max-w-full"
                aria-label={t('settings.memorySystems.forBot.pickBot', 'Bot')}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {bots.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {entry.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-xs text-muted-foreground">{botAgentLabel(bot.agent)}</span>
          </div>
          <BotMemorySettings bot={bot} />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t('settings.memorySystems.forBot.noBots', 'No bots yet. Make one, then choose here.')}
        </p>
      )}
    </SettingsGroup>
  )
}
