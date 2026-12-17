import { useState } from 'react'
import { Bot as BotIcon } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { updateBotReporting } from '@/components/bots/bot-update-reporting'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { BotMemoryConfigEditor } from './BotMemoryConfigEditor'

type MemoryBotConfigSectionProps = {
  target: RuntimeClientTarget
}

export function MemoryBotConfigSection({ target }: MemoryBotConfigSectionProps): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRuntimeTargetHostId(target)
  const bots = useHostBots(hostId)
  const [pickedBotId, setPickedBotId] = useState<string>('')
  const selectedBot = bots.find((bot) => bot.id === pickedBotId) ?? bots[0] ?? null

  return (
    <div className="space-y-6">
      <SettingsGroup
        title={t('settings.memory.botConfigSectionTitle', 'Per-bot memory configuration')}
        description={t(
          'settings.memory.botConfigSectionDescription',
          'Configure native local MEMORY.md and external memory bindings per bot. Changes sync directly with each bot’s External memory page.'
        )}
        action={
          bots.length > 0 ? (
            <Select value={selectedBot?.id ?? ''} onValueChange={setPickedBotId}>
              <SelectTrigger
                size="sm"
                aria-label={t('settings.memory.selectBotLabel', 'Select bot')}
                className="w-56"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {bots.map((bot) => (
                  <SelectItem key={bot.id} value={bot.id}>
                    {bot.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : undefined
        }
      >
        {!selectedBot ? (
          <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
            <BotIcon className="size-4 shrink-0" />
            <span>
              {t(
                'settings.memory.noBotsOnHost',
                'Create a bot on this host to configure per-bot memory settings.'
              )}
            </span>
          </div>
        ) : (
          <div className="py-2 text-xs text-muted-foreground">
            {t('settings.memory.editingBotNotice', 'Editing memory configuration for {{name}}.', {
              name: selectedBot.name
            })}
          </div>
        )}
      </SettingsGroup>

      <p
        role="status"
        className="rounded-md border border-border px-3 py-2 text-xs text-muted-foreground"
      >
        {t(
          'settings.memory.legacyTerminalLimitation',
          'Worker memory tools are injected only when Orca launches a fresh worker terminal. When the same Bot takes over the same still-running Orca terminal and its pre-provisioned memory channel is still valid, the existing process can continue with the current dispatch permissions intersected with the original channel ceiling, while the old dispatch authorization and scratch context are released. Cross-Bot takeovers, terminals without a valid channel, and closed, revoked, expired or credential-changed terminals need a fresh worker terminal; revoked credentials are never re-authorized.'
        )}
      </p>

      {selectedBot ? (
        <BotMemoryConfigEditor
          key={selectedBot.id}
          bot={selectedBot}
          target={target}
          update={(updates) => updateBotReporting(selectedBot, updates)}
        />
      ) : null}
    </div>
  )
}
