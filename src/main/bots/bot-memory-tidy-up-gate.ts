import { botNativeMemoryOn, tidyUpSupported, type Bot } from '../../shared/bot-types'

export function tidyNativeOn(bot: Bot, isNativeMemoryEnabled?: (bot: Bot) => boolean): boolean {
  return botNativeMemoryOn(bot) && (isNativeMemoryEnabled?.(bot) ?? true)
}

export function effectiveTidyBot(bot: Bot, isNativeMemoryEnabled?: (bot: Bot) => boolean): Bot {
  return tidyNativeOn(bot, isNativeMemoryEnabled) ? bot : { ...bot, nativeMemory: { on: false } }
}

export function findTidyBot(
  bots: readonly Bot[],
  botId: string,
  isNativeMemoryEnabled?: (bot: Bot) => boolean
): Bot | undefined {
  const found = bots.find((entry) => entry.id === botId)
  return found ? effectiveTidyBot(found, isNativeMemoryEnabled) : undefined
}

export function tidyBotBusy(
  bot: Bot,
  unsettled: { has(botId: string, turnRunning: (sessionId: string) => boolean): boolean },
  turnRunning: (sessionId: string) => boolean,
  depsBusy: (bot: Bot) => boolean
): boolean {
  return unsettled.has(bot.id, turnRunning) || depsBusy(bot)
}

export function tidyBotIdle(
  bot: Bot,
  isNativeMemoryEnabled: ((bot: Bot) => boolean) | undefined,
  busy: (bot: Bot) => boolean
): boolean {
  return (
    !bot.paused &&
    tidyNativeOn(bot, isNativeMemoryEnabled) &&
    tidyUpSupported(bot.agent) &&
    !busy(bot)
  )
}
