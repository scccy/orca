import { botNativeMemoryOn } from '../../shared/memory-providers/memory-provider-schemas'
import { botOfCaller, type BotCallerRuntime } from './bot-of-caller'

/** Restrict the bot's own global search, not the owner's index or bot-to-bot mail. */
export function assertBotSessionSearchAllowed(
  runtime: BotCallerRuntime,
  callerSessionId: string | undefined,
  pairedDeviceId: string | undefined
): void {
  const bot = botOfCaller(runtime, callerSessionId, pairedDeviceId)
  if (bot && (!botNativeMemoryOn(bot) || runtime.memoryProviders?.isGlobalTakeoverActiveSync())) {
    throw Object.assign(
      new Error('Session search is disabled for this bot because native memory is off.'),
      { code: 'forbidden' }
    )
  }
}
