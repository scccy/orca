import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import {
  botExternalMemory,
  BOT_EXTERNAL_MEMORY_ENDPOINT_MAX_LENGTH,
  BOT_EXTERNAL_MEMORY_PROTOCOLS,
  isBotExternalMemoryProtocol,
  type BotExternalMemoryProtocol,
  type BotExternalMemoryUpdate
} from '../../../../../shared/bots/bot-external-memory'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSubsectionHeader
} from '../form-controls/SettingsFormControls'
import { useSaveOnClose } from './use-save-on-close'

/**
 * Settings › Bots › External memory: the service it would reach instead of MEMORY.md. Saved as typed,
 * with nothing reading it yet, so the fields stay editable while it is off.
 */
export function BotExternalMemorySection({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const setting = botExternalMemory(bot)
  const saved = setting.endpoint ?? ''
  const [endpoint, setEndpoint] = useState(saved)
  const [seen, setSeen] = useState(saved)
  if (saved !== seen) {
    // Changed elsewhere (the bot, asked in chat): follow it unless the owner is typing.
    setSeen(saved)
    if (endpoint.trim() === seen) {
      setEndpoint(saved)
    }
  }
  // Only the changed field, so quick edits never undo each other.
  const change = (next: BotExternalMemoryUpdate): void => {
    void update({ externalMemory: { ...setting, ...next } })
  }
  useSaveOnClose(endpoint.trim() !== saved ? () => change({ endpoint }) : null)

  const protocolLabel = (protocol: BotExternalMemoryProtocol): string =>
    protocol === 'http'
      ? t('settings.bots.externalMemory.protocols.http', 'HTTP')
      : t('settings.bots.externalMemory.protocols.mcp', 'MCP')
  const endpointId = `bot-external-memory-endpoint-${bot.id}`
  return (
    <section className="space-y-4">
      <SettingsSubsectionHeader
        title={t('settings.bots.externalMemory.title', 'External memory')}
        description={t(
          'settings.bots.externalMemory.description',
          'Keep the memory of {{name}} in a service outside Orca.',
          { name: bot.name }
        )}
      />
      <SettingsRow
        label={t('settings.bots.externalMemory.enable', 'Use external memory')}
        description={t(
          'settings.bots.externalMemory.enableDescription',
          'Once Orca connects to it, MEMORY.md and its topic files are no longer put in chats.'
        )}
        control={
          <Switch
            checked={setting.on}
            onCheckedChange={() => change({ on: !setting.on })}
            aria-label={t('settings.bots.externalMemory.enable', 'Use external memory')}
          />
        }
      />
      <SettingsRow
        label={t('settings.bots.externalMemory.protocol', 'Protocol')}
        description={
          setting.protocol === 'http'
            ? t(
                'settings.bots.externalMemory.protocolDescriptionHttp',
                'HTTP talks to a memory service that already runs somewhere else.'
              )
            : t(
                'settings.bots.externalMemory.protocolDescriptionMcp',
                'MCP starts the memory service, or joins one this computer already runs.'
              )
        }
        control={
          <SettingsSegmentedControl
            value={setting.protocol}
            onChange={(protocol) => {
              if (isBotExternalMemoryProtocol(protocol) && protocol !== setting.protocol) {
                change({ protocol })
              }
            }}
            options={BOT_EXTERNAL_MEMORY_PROTOCOLS.map((protocol) => ({
              value: protocol,
              label: protocolLabel(protocol)
            }))}
            ariaLabel={t('settings.bots.externalMemory.protocol', 'Protocol')}
          />
        }
      />
      <div className="space-y-2 py-3">
        <Label htmlFor={endpointId}>{t('settings.bots.externalMemory.endpoint', 'Endpoint')}</Label>
        <Input
          id={endpointId}
          className="h-9"
          value={endpoint}
          maxLength={BOT_EXTERNAL_MEMORY_ENDPOINT_MAX_LENGTH}
          placeholder={
            setting.protocol === 'http'
              ? t(
                  'settings.bots.externalMemory.endpointPlaceholderHttp',
                  'https://memory.example.com'
                )
              : t(
                  'settings.bots.externalMemory.endpointPlaceholderMcp',
                  'Server name or start command, such as npx openviking-mcp'
                )
          }
          onChange={(event) => setEndpoint(event.target.value)}
          onBlur={() => {
            if (endpoint.trim() !== saved) {
              change({ endpoint })
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.currentTarget.blur()
            }
          }}
        />
        <p className="text-xs text-muted-foreground">
          {setting.protocol === 'http'
            ? t(
                'settings.bots.externalMemory.endpointDescriptionHttp',
                'Optional. The URL Orca would call, or leave empty for the service’s default.'
              )
            : t(
                'settings.bots.externalMemory.endpointDescriptionMcp',
                'Optional. An MCP server name, or the command that starts one, or leave empty for the service’s default.'
              )}
        </p>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        {t(
          'settings.bots.externalMemory.notWired',
          'Orca saves this choice for now and does not connect to it yet. Until it does, every chat keeps using MEMORY.md.'
        )}
      </p>
    </section>
  )
}
