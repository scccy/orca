// External memory: a bot's owner may point its memory at a service outside Orca instead of MEMORY.md.
// Only the owner's choice is saved here; wiring it into a chat is not part of it yet.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** How the bot would reach the service: an MCP server it launches or joins, or an HTTP endpoint. */
export const BOT_EXTERNAL_MEMORY_PROTOCOLS = ['mcp', 'http'] as const
export type BotExternalMemoryProtocol = (typeof BOT_EXTERNAL_MEMORY_PROTOCOLS)[number]

export const BOT_EXTERNAL_MEMORY_ENDPOINT_MAX_LENGTH = 2048

export const BotExternalMemorySchema = lazyZodSchema(() =>
  z.object({
    on: z.boolean(),
    // A protocol a newer client saved reads as MCP rather than voiding the whole setting.
    protocol: z.enum(BOT_EXTERNAL_MEMORY_PROTOCOLS).catch('mcp'),
    /** An MCP server name or start command, or an HTTP URL; empty means the service's default. */
    endpoint: z.string().max(BOT_EXTERNAL_MEMORY_ENDPOINT_MAX_LENGTH).optional().catch(undefined)
  })
)

export type BotExternalMemory = z.infer<typeof BotExternalMemorySchema>
/** An edit names only the fields it changes; the rest keep what the bot has. */
export type BotExternalMemoryUpdate = Partial<BotExternalMemory>

export const BOT_EXTERNAL_MEMORY_DEFAULTS: BotExternalMemory = { on: false, protocol: 'mcp' }

/** The bot's setting, or the defaults when it has never been changed. */
export function botExternalMemory(bot: { externalMemory?: BotExternalMemory }): BotExternalMemory {
  return bot.externalMemory ?? BOT_EXTERNAL_MEMORY_DEFAULTS
}

/** Only the fields an edit names change, so two quick edits never undo each other. */
export function patchExternalMemory(
  current: BotExternalMemory,
  patch: Partial<BotExternalMemory>
): BotExternalMemory {
  const endpoint = patch.endpoint !== undefined ? patch.endpoint.trim() : current.endpoint
  return {
    on: patch.on ?? current.on,
    // Switching protocols keeps the endpoint, which an MCP command and an HTTP URL may share.
    protocol: patch.protocol ?? current.protocol,
    ...(endpoint ? { endpoint } : {})
  }
}

export function isBotExternalMemoryProtocol(value: string): value is BotExternalMemoryProtocol {
  return BOT_EXTERNAL_MEMORY_PROTOCOLS.some((protocol) => protocol === value)
}
