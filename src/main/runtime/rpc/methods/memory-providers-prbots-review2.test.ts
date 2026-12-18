import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { DESKTOP_RPC_CALLER } from '../callers/rpc-caller-identity'
import {
  CHAT_A,
  CHAT_B,
  CHAT_C,
  PRBOT_CALLER,
  cleanupPrBotTestResources,
  resetPrBotTestStore
} from './memory-providers-prbots-kb-fixtures'
import { setupHarness } from './memory-providers-prbots-kb-harness.test-fixture'

type Harness = Awaited<ReturnType<typeof setupHarness>>

const MUTATING_METHODS = new Set([
  'ensureProjectKB',
  'ingestProjectDocs',
  'linkBotToProjectKB',
  'unlinkBotFromProjectKB',
  'deleteProjectKB',
  'createDocument',
  'updateDocument',
  'deleteDocument'
])

beforeEach(() => {
  resetPrBotTestStore()
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await cleanupPrBotTestResources()
})

async function grant(h: Harness, botId: string, projectKey: string): Promise<void> {
  const result = await h.call(
    'memoryProviders.grantPrBotProject',
    { botId, projectKey },
    DESKTOP_RPC_CALLER
  )
  expect(result).toMatchObject({ ok: true })
}

async function setDelegation(h: Harness, delegateBotId: string): Promise<void> {
  const result = await h.call(
    'memoryProviders.setDelegation',
    { delegateBotId },
    DESKTOP_RPC_CALLER
  )
  expect(result).toMatchObject({ ok: true })
}

function callsSince(calls: { method: string }[], start: number): { method: string }[] {
  return calls.slice(start)
}

describe('PRBot caller and target provider validation review fixes', () => {
  it('rejects mismatched caller provider when target matches for bind, unbind, and delegated sync', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-b', 'proj-b')
      await setDelegation(h, 'bot-b')
      h.replaceBot('bot-b', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, providerId: 'legacy-mem' }
      }))
      const asB = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_B })
      const fakeStart = h.fake.calls.length
      const legacyStart = h.legacy.calls.length

      const bind = await asB('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-b',
        botId: 'bot-normal',
        kbId: 'kb-proj-b',
        permission: 'rw'
      })
      expect(bind.ok).toBe(false)
      expect(JSON.stringify(bind)).toContain('configured for memory provider')
      expect(JSON.stringify(bind)).not.toContain('legacy-mem')
      expect(
        callsSince(h.fake.calls, fakeStart).filter((c) => MUTATING_METHODS.has(c.method))
      ).toEqual([])
      expect(
        callsSince(h.legacy.calls, legacyStart).filter((c) => MUTATING_METHODS.has(c.method))
      ).toEqual([])
      expect(h.bots[3]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])

      const unbindStart = h.fake.calls.length
      const unbindAttempt = await asB('memoryProviders.unbindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-b',
        botId: 'bot-normal',
        kbId: 'kb-proj-b'
      })
      expect(unbindAttempt.ok).toBe(false)
      expect(JSON.stringify(unbindAttempt)).toContain('configured for memory provider')
      expect(JSON.stringify(unbindAttempt)).not.toContain('legacy-mem')
      expect(callsSince(h.fake.calls, unbindStart)).toEqual([])
      expect(h.bots[3]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])

      const syncStart = h.fake.calls.length
      const legacySyncStart = h.legacy.calls.length
      const sync = await asB('memoryProviders.syncProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_B,
        projectKey: 'proj-b',
        directory: h.dirB,
        linkBot: true,
        botId: 'bot-normal'
      })
      expect(sync.ok).toBe(false)
      expect(JSON.stringify(sync)).toContain('configured for memory provider')
      expect(JSON.stringify(sync)).not.toContain('legacy-mem')
      expect(
        callsSince(h.fake.calls, syncStart).filter((c) => MUTATING_METHODS.has(c.method))
      ).toEqual([])
      expect(
        callsSince(h.legacy.calls, legacySyncStart).filter((c) => MUTATING_METHODS.has(c.method))
      ).toEqual([])
      expect(h.bots[3]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])
    } finally {
      await h.cleanup()
    }
  })

  it('rejects caller provider changes while waiting when the target provider still matches', async () => {
    const bindHarness = await setupHarness()
    try {
      await grant(bindHarness, 'bot-b', 'proj-b')
      await bindHarness.fake.provider.sharedKnowledge!.ensureProjectKB!({
        projectKey: 'proj-b',
        projectName: 'Project B'
      })
      const originalList = bindHarness.fake.provider.sharedKnowledge!.listLinkedKBs!
      let switched = false
      bindHarness.fake.provider.sharedKnowledge!.listLinkedKBs = async (input) => {
        if (!switched) {
          switched = true
          bindHarness.replaceBot('bot-b', (bot) => ({
            ...bot,
            externalMemory: { ...bot.externalMemory!, providerId: 'legacy-mem' }
          }))
        }
        return originalList(input)
      }
      const bind = await bindHarness.call(
        'memoryProviders.bindProjectKb',
        {
          providerId: 'fake-mem',
          projectKey: 'proj-b',
          botId: 'bot-normal',
          kbId: 'kb-proj-b',
          permission: 'rw'
        },
        PRBOT_CALLER,
        { sessionId: CHAT_B }
      )
      expect(bind.ok).toBe(false)
      expect(JSON.stringify(bind)).toContain('configured for memory provider')
      expect(JSON.stringify(bind)).not.toContain('legacy-mem')
      expect(bindHarness.fake.calls.some((call) => call.method === 'linkBotToProjectKB')).toBe(
        false
      )
      expect(bindHarness.bots[3]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])
    } finally {
      await bindHarness.cleanup()
    }

    const syncHarness = await setupHarness()
    try {
      await grant(syncHarness, 'bot-b', 'proj-b')
      await setDelegation(syncHarness, 'bot-b')
      const originalEnsure = syncHarness.fake.provider.sharedKnowledge!.ensureProjectKB!
      let switched = false
      syncHarness.fake.provider.sharedKnowledge!.ensureProjectKB = async (input) => {
        const result = await originalEnsure(input)
        if (!switched) {
          switched = true
          syncHarness.replaceBot('bot-b', (bot) => ({
            ...bot,
            externalMemory: { ...bot.externalMemory!, providerId: 'legacy-mem' }
          }))
        }
        return result
      }
      const sync = await syncHarness.call(
        'memoryProviders.syncProjectKb',
        {
          providerId: 'fake-mem',
          callerSessionId: CHAT_B,
          projectKey: 'proj-b',
          directory: syncHarness.dirB,
          linkBot: true,
          botId: 'bot-normal'
        },
        PRBOT_CALLER,
        { sessionId: CHAT_B }
      )
      expect(sync.ok).toBe(false)
      expect(JSON.stringify(sync)).toContain('configured for memory provider')
      expect(JSON.stringify(sync)).not.toContain('legacy-mem')
      expect(syncHarness.fake.calls.some((call) => call.method === 'ingestProjectDocs')).toBe(false)
      expect(syncHarness.fake.calls.some((call) => call.method === 'linkBotToProjectKB')).toBe(
        false
      )
      expect(syncHarness.bots[3]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])
    } finally {
      await syncHarness.cleanup()
    }
  })

  it('rejects self-binding a project-scoped PRBot to another authorized project while keeping zero-project and same-project bindings', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-b', 'proj-a')
      await grant(h, 'bot-c', 'proj-zero')
      await grant(h, 'bot-a', 'proj-a')
      await setDelegation(h, 'bot-b')
      const asB = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_B })
      const callsBefore = h.fake.calls.length
      const selfBind = await asB('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-a'
      })
      expect(selfBind.ok).toBe(false)
      expect(JSON.stringify(selfBind)).toContain('does not belong to project')
      expect(h.fake.calls.slice(callsBefore).filter((c) => MUTATING_METHODS.has(c.method))).toEqual(
        []
      )
      expect(h.bots[1]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])

      const syncBefore = h.fake.calls.length
      const selfSync = await asB('memoryProviders.syncProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_B,
        projectKey: 'proj-a',
        linkBot: true
      })
      expect(selfSync.ok).toBe(false)
      expect(JSON.stringify(selfSync)).toContain('does not belong to project')
      expect(h.fake.calls.slice(syncBefore).some((c) => MUTATING_METHODS.has(c.method))).toBe(false)
      expect(h.bots[1]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])

      const asC = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_C })
      const zeroBind = await asC('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-zero',
        permission: 'rw'
      })
      expect(zeroBind).toMatchObject({ ok: true, result: { bound: true, botId: 'bot-c' } })
      expect(h.bots[2]!.externalMemory?.linkedProjectKeys ?? []).toEqual(['proj-zero'])

      const asA = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_A })
      const sameProjectBind = await asA('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        permission: 'ro'
      })
      expect(sameProjectBind).toMatchObject({ ok: true, result: { bound: true, botId: 'bot-a' } })
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys ?? []).toEqual(['proj-a'])
    } finally {
      await h.cleanup()
    }
  })
})
