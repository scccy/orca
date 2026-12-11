// External memory: a bot's owner may point its memory at one of the bot's own MCP servers instead of
// the bot's MEMORY.md. Only the owner's choice is saved here; connecting it is a later step.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BotExternalMemorySchema = lazyZodSchema(() =>
  z.object({
    on: z.boolean(),
    /** The bot's MCP server, by the name its Tools page lists it under; null until one is picked. */
    serverId: z.string().min(1).max(128).nullable().catch(null)
  })
)

export type BotExternalMemory = z.infer<typeof BotExternalMemorySchema>

export const BOT_EXTERNAL_MEMORY_DEFAULTS: BotExternalMemory = { on: false, serverId: null }

/** The bot's setting, or the defaults when it has never been changed. */
export function botExternalMemory(bot: { externalMemory?: BotExternalMemory }): BotExternalMemory {
  return bot.externalMemory ?? BOT_EXTERNAL_MEMORY_DEFAULTS
}

/** Only the fields an edit names change, so two quick edits never undo each other. */
export function patchExternalMemory(
  current: BotExternalMemory,
  patch: Partial<BotExternalMemory>
): BotExternalMemory {
  return {
    on: patch.on ?? current.on,
    serverId: patch.serverId !== undefined ? patch.serverId : current.serverId
  }
}
