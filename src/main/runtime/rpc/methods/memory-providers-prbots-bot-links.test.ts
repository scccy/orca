import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { DESKTOP_RPC_CALLER } from '../callers/rpc-caller-identity'
import {
  CHAT_A,
  PRBOT_CALLER,
  cleanupPrBotTestResources,
  resetPrBotTestStore
} from './memory-providers-prbots-kb-fixtures'
import { setupHarness } from './memory-providers-prbots-kb-harness.test-fixture'

type Harness = Awaited<ReturnType<typeof setupHarness>>

function gateProvider<Input, Output>(
  method: (input: Input) => Promise<Output>
): {
  wrapped: (input: Input) => Promise<Output>
  entered: Promise<void>
  release: () => void
} {
  let release!: () => void
  let markEntered!: () => void
  let released = false
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve
  })
  return {
    entered,
    release: () => release(),
    wrapped: async (input: Input) => {
      if (!released) {
        released = true
        markEntered()
        await gate
      }
      return method(input)
    }
  }
}

async function grantA(h: Harness): Promise<void> {
  const result = await h.call(
    'memoryProviders.grantPrBotProject',
    { botId: 'bot-a', projectKey: 'proj-a' },
    DESKTOP_RPC_CALLER
  )
  expect(result).toMatchObject({ ok: true })
  const created = await h.call(
    'memoryProviders.createProjectKb',
    { providerId: 'fake-mem', callerSessionId: CHAT_A },
    PRBOT_CALLER,
    { sessionId: CHAT_A }
  )
  expect(created).toMatchObject({ ok: true, result: { kbId: 'kb-proj-a' } })
}

function bindAsA(h: Harness) {
  return h.call(
    'memoryProviders.bindProjectKb',
    {
      providerId: 'fake-mem',
      callerSessionId: CHAT_A,
      kbId: 'kb-proj-a',
      permission: 'ro'
    },
    PRBOT_CALLER,
    { sessionId: CHAT_A }
  )
}

beforeEach(() => {
  resetPrBotTestStore()
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await cleanupPrBotTestResources()
})

describe('memoryProviders PRBot bot link updates', () => {
  it('merges concurrent linked project keys inside the bot update', async () => {
    const h = await setupHarness()
    try {
      await grantA(h)
      const api = h.fake.provider.sharedKnowledge!
      const originalList = api.listLinkedKBs
      const gate = gateProvider(originalList)
      api.listLinkedKBs = gate.wrapped
      const pending = bindAsA(h)
      await gate.entered
      h.replaceBot('bot-a', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, linkedProjectKeys: ['proj-concurrent'] }
      }))
      gate.release()
      const result = await pending
      expect(result).toMatchObject({ ok: true, result: { bound: true } })
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys).toEqual(
        expect.arrayContaining(['proj-concurrent', 'proj-a'])
      )
      expect(h.fake.kbs.get('kb-proj-a')!.linked.get('bot-a')).toBe('ro')
    } finally {
      await h.cleanup()
    }
  })

  it('does not link or write config when the target Bot provider changes during ownership checks', async () => {
    const h = await setupHarness()
    try {
      await grantA(h)
      const api = h.fake.provider.sharedKnowledge!
      const originalList = api.listLinkedKBs
      const gate = gateProvider(originalList)
      api.listLinkedKBs = gate.wrapped
      const pending = bindAsA(h)
      await gate.entered
      h.replaceBot('bot-a', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, providerId: 'legacy-mem' }
      }))
      gate.release()
      const result = await pending
      expect(result.ok).toBe(false)
      expect(h.fake.kbs.get('kb-proj-a')!.linked.has('bot-a')).toBe(false)
      expect(h.fake.calls.filter((call) => call.method === 'linkBotToProjectKB')).toHaveLength(0)
      const current = h.bots[0]!
      expect(current.externalMemory?.providerId).toBe('legacy-mem')
      expect(current.externalMemory?.linkedProjectKeys ?? []).not.toContain('proj-a')
    } finally {
      await h.cleanup()
    }
  })

  it('does not write old links into a new provider configuration when the Bank changes during link', async () => {
    const h = await setupHarness()
    try {
      await grantA(h)
      const api = h.fake.provider.sharedKnowledge!
      const originalLink = api.linkBotToProjectKB
      const gate = gateProvider(originalLink)
      api.linkBotToProjectKB = gate.wrapped
      const pending = bindAsA(h)
      await gate.entered
      h.replaceBot('bot-a', (bot) => ({
        ...bot,
        externalMemory: {
          ...bot.externalMemory!,
          botConfig: { ...bot.externalMemory!.botConfig, bot_key: 'rotated' }
        }
      }))
      gate.release()
      const result = await pending
      expect(result.ok).toBe(false)
      const current = h.bots[0]!
      expect(current.externalMemory?.botConfig).toMatchObject({ bot_key: 'rotated' })
      expect(current.externalMemory?.linkedProjectKeys ?? []).not.toContain('proj-a')
    } finally {
      await h.cleanup()
    }
  })

  it('does not write links when the target Bot leaves the project during ownership checks', async () => {
    const h = await setupHarness()
    try {
      await grantA(h)
      const api = h.fake.provider.sharedKnowledge!
      const originalList = api.listLinkedKBs
      const gate = gateProvider(originalList)
      api.listLinkedKBs = gate.wrapped
      const pending = bindAsA(h)
      await gate.entered
      h.replaceBot('bot-a', (bot) => ({ ...bot, projectId: 'proj-b' }))
      gate.release()
      const result = await pending
      expect(result.ok).toBe(false)
      expect(h.fake.kbs.get('kb-proj-a')!.linked.has('bot-a')).toBe(false)
      expect(h.bots[0]!.projectId).toBe('proj-b')
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys ?? []).not.toContain('proj-a')
    } finally {
      await h.cleanup()
    }
  })
})
