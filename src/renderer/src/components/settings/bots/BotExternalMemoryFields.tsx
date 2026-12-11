// One bot's external memory: the switch and the bot's own MCP server its memory would live in. The
// bot's page and Settings › AI capabilities › Memory systems both render this, so the two agree.
import { useTranslate } from '@/i18n/use-translate'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import {
  botExternalMemory,
  type BotExternalMemory
} from '../../../../../shared/bots/bot-external-memory'
import { useBotTools } from '../../bots/bot-tool-checks'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'

/** `serverId` never reaches state: a pick names one of the bot's servers or turns it off. */
const NONE = 'none'

/** A bot's own MCP servers, as its Tools page lists them; the servers its memory may use. */
export type BotMemoryServer = { id: string; name: string; detail: string }

export function useBotMemoryServers(bot: Bot): {
  status: 'loading' | 'error' | 'ready'
  servers: BotMemoryServer[]
} {
  const { view } = useBotTools(bot, 'finished')
  return {
    status: view.status,
    // Keyed by name: the Tools page lists each server by name, so that is what the bot's choice names.
    servers:
      view.status === 'ready'
        ? view.tools.own.map((tool) => ({ id: tool.name, name: tool.name, detail: tool.detail }))
        : []
  }
}

export function BotExternalMemoryFields({
  bot,
  servers,
  update
}: {
  bot: Bot
  /** The bot's own MCP servers, from `useBotMemoryServers`. */
  servers: readonly BotMemoryServer[]
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const setting = botExternalMemory(bot)
  const selected = servers.find((server) => server.id === setting.serverId)
  // Only the fields an edit names change, so a quick switch flip never undoes the pick.
  const change = (next: { on?: boolean; serverId?: string | null }): void => {
    const merged: BotExternalMemory = {
      on: next.on ?? setting.on,
      serverId: next.serverId !== undefined ? next.serverId : setting.serverId
    }
    void update({ externalMemory: merged })
  }
  const empty = servers.length === 0
  const systemLabel = t('settings.bots.externalMemory.system', 'Memory system')
  return (
    <>
      <SettingsSwitchRow
        label={t('settings.bots.externalMemory.enable', 'Use external memory')}
        description={t(
          'settings.bots.externalMemory.enableDescription',
          'The bot’s memory then lives in the server below. MEMORY.md is no longer put in chats.'
        )}
        checked={setting.on}
        onChange={() => change({ on: !setting.on })}
      />
      <SettingsRow
        label={systemLabel}
        description={
          empty
            ? t(
                'settings.bots.externalMemory.noServers',
                'Add one in Settings › AI capabilities › MCP servers first.'
              )
            : setting.on && !selected
              ? t(
                  'settings.bots.externalMemory.serverGone',
                  'That server is gone. Pick another one.'
                )
              : selected?.detail
        }
        control={
          <Select
            value={setting.serverId ?? NONE}
            disabled={!setting.on || empty}
            onValueChange={(value) => {
              change(value === NONE ? { on: false } : { on: true, serverId: value })
            }}
          >
            <SelectTrigger size="sm" className="w-64 max-w-full" aria-label={systemLabel}>
              <SelectValue
                placeholder={t('settings.bots.externalMemory.noneSelected', 'Not selected')}
              />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE} disabled={!setting.on}>
                {t('settings.bots.externalMemory.none', 'Not used')}
              </SelectItem>
              {servers.map((server) => (
                <SelectItem key={server.id} value={server.id}>
                  {server.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </>
  )
}

/** The line both pages end on: saved now, connected later. */
export function BotExternalMemoryNotConnected(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-xs leading-5 text-muted-foreground">
      {t(
        'settings.bots.externalMemory.notConnected',
        'This version only saves the setting. Memory reads and writes through the server, and turning off the local MEMORY.md, come in a later step.'
      )}
    </p>
  )
}
