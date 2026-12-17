import { describe, expect, it } from 'vitest'
import { BotSchema } from '../../shared/bot-types'
import { BotUpdate } from '../../shared/rpc-contract/bots-lifecycle-params'
import { applyBotUpdates } from '../../shared/rpc-contract/bots-params'
import { AiVaultSearchRequestSchema } from '../../shared/ai-vault/search/ai-vault-search-contract'
import { assertBotSessionSearchAllowed } from './bot-session-search-policy'
import { botRequestRefusal } from './bot-request-policy'

const bot = BotSchema.parse({
  id: 'to',
  name: 'Receiver',
  hostId: 'local',
  folder: 'receiver',
  folderWorkspaceId: 'folder-receiver',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1,
  nativeMemory: { on: false }
})

describe('bot peer requests independent of native memory', () => {
  const request = { enabled: true, type: 'question', toOtherChat: true, senderBotId: 'from' }

  it('persists an inbound list, distinguishing unset, empty and cleared', () => {
    const update = (allowedPeerBotIds: string[] | null) =>
      BotUpdate.parse({ botId: bot.id, updates: { allowedPeerBotIds } }).updates
    expect(botRequestRefusal({ ...request, target: bot })).toBeNull()
    const target = BotSchema.parse(applyBotUpdates(bot, update(['from', 'from'])))
    expect(target.allowedPeerBotIds).toEqual(['from'])
    expect(botRequestRefusal({ ...request, target })).toBeNull()
    expect(botRequestRefusal({ ...request, target, senderBotId: 'other' })?.code).toBe(
      'bot_peer_not_allowed'
    )
    const closed = BotSchema.parse(applyBotUpdates(target, update([])))
    expect(botRequestRefusal({ ...request, target: closed })?.code).toBe('bot_peer_not_allowed')
    const open = BotSchema.parse(applyBotUpdates(closed, update(null)))
    expect(open.allowedPeerBotIds).toBeUndefined()
    expect(botRequestRefusal({ ...request, target: open })).toBeNull()
  })

  it('does not block owners or the same bot but refuses paired bots without local ids', () => {
    const target = { ...bot, allowedPeerBotIds: [] }
    expect(botRequestRefusal({ ...request, target, senderBotId: null })).toBeNull()
    expect(botRequestRefusal({ ...request, target, senderBotId: bot.id })).toBeNull()
    expect(
      botRequestRefusal({ ...request, target, senderBotId: null, fromPairedBot: true })?.code
    ).toBe('bot_peer_not_allowed')
  })
})

describe('native memory and global session search', () => {
  it('refuses a disabled bot without affecting owner or non-bot search', () => {
    const runtime = {
      bots: { enabled: () => true, list: () => [bot] },
      lookAround: { botOfLook: (id: string) => (id === 'bot-look' ? bot.id : null) }
    }
    const { callerSessionId } = AiVaultSearchRequestSchema.parse({
      query: 'topic',
      callerSessionId: 'bot-look'
    })
    expect(() => assertBotSessionSearchAllowed(runtime, callerSessionId, undefined)).toThrow(
      /native memory is off/
    )
    expect(() => assertBotSessionSearchAllowed(runtime, undefined, undefined)).not.toThrow()
    expect(() => assertBotSessionSearchAllowed(runtime, 'other', undefined)).not.toThrow()
    const enabled = {
      ...runtime,
      bots: { ...runtime.bots, list: () => [{ ...bot, nativeMemory: { on: true } }] }
    }
    expect(() => assertBotSessionSearchAllowed(enabled, callerSessionId, undefined)).not.toThrow()
  })
})
