import { Brain, Database, Smile } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotHome } from '../../settings/bots/bot-home-files'
import { useBotMemoryTopicCount } from '../../settings/bots/use-bot-memory-topics'
import { memoryValue } from '../bot-settings-row-states'
import type { BotSettingsPage } from './bot-settings-place'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

function HomeSoulAndMemoryRows({
  home,
  open
}: {
  home: BotHome
  open: (page: BotSettingsPage) => void
}): React.JSX.Element {
  const t = useTranslate()
  const topicFiles = useBotMemoryTopicCount(home)
  return (
    <>
      <SettingsInsetRow
        icon={<Smile />}
        title={t('settings.bots.soul', 'Soul')}
        page="soul"
        onOpen={() => open('soul')}
      />
      <SettingsInsetRow
        icon={<Brain />}
        title={t('settings.bots.memory', 'Memory')}
        value={memoryValue(topicFiles)}
        page="memory"
        onOpen={() => open('memory')}
      />
    </>
  )
}

export function BotSoulAndMemoryGroup({
  bot,
  home,
  open
}: {
  bot: Bot
  home: BotHome | null
  open: (page: BotSettingsPage) => void
}): React.JSX.Element {
  const t = useTranslate()
  const externalMemoryValue = bot.externalMemory?.on
    ? (bot.externalMemory.providerId ?? t('settings.bots.externalMemory.on', 'On'))
    : t('settings.bots.externalMemory.off', 'Off')
  return (
    <SettingsInsetGroup title={t('bots.settingsView.soulAndMemory', 'Soul and memory')}>
      {home ? <HomeSoulAndMemoryRows home={home} open={open} /> : null}
      <SettingsInsetRow
        icon={<Database />}
        title={t('settings.bots.externalMemory.title', 'External memory')}
        value={externalMemoryValue}
        page="external-memory"
        onOpen={() => open('external-memory')}
      />
    </SettingsInsetGroup>
  )
}
