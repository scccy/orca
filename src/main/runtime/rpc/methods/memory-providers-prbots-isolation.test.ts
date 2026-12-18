import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { DESKTOP_RPC_CALLER } from '../callers/rpc-caller-identity'
import {
  CHAT_A,
  CHAT_B,
  CHAT_NORMAL,
  PRBOT_CALLER,
  WORKER_A,
  cleanupPrBotTestResources,
  documentFromRpc,
  resetPrBotTestStore
} from './memory-providers-prbots-kb-fixtures'
import { setupHarness } from './memory-providers-prbots-kb-harness.test-fixture'

type Harness = Awaited<ReturnType<typeof setupHarness>>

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

function projectSnapshot(h: Harness, projectKey: string): string {
  return JSON.stringify(
    [...h.fake.kbs.values()]
      .filter((kb) => kb.projectKey === projectKey)
      .map((kb) => ({
        kbId: kb.kbId,
        name: kb.name,
        linked: [...kb.linked.entries()],
        documents: [...kb.documents.values()]
      }))
  )
}

describe('PRBot project isolation, provider ownership and legacy entry points', () => {
  it('rejects cross-project KB/document management and binds in both directions while preserving same-project management', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-a', 'proj-a')
      await grant(h, 'bot-b', 'proj-b')
      const asA = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_A })
      const asB = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_B })
      const markerA = `ALPHA-T20-${crypto.randomUUID()}`
      const markerB = `BETA-T20-${crypto.randomUUID()}`

      const createdA = await asA('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        title: 'Alpha T20',
        content: markerA
      })
      const createdB = await asB('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        title: 'Beta T20',
        content: markerB
      })
      expect(createdA).toMatchObject({ ok: true })
      expect(createdB).toMatchObject({ ok: true })
      const docA = documentFromRpc(createdA).documentId
      const docB = documentFromRpc(createdB).documentId
      const snapshotB = projectSnapshot(h, 'proj-b')
      const linkedB = JSON.stringify(h.bots[1]!.externalMemory?.linkedProjectKeys ?? [])

      const attempts: { method: string; params: Record<string, unknown> }[] = [
        {
          method: 'memoryProviders.listProjectDocuments',
          params: { providerId: 'fake-mem', projectKey: 'proj-b' }
        },
        {
          method: 'memoryProviders.createProjectDocument',
          params: { providerId: 'fake-mem', projectKey: 'proj-b', title: 'Injected', content: 'x' }
        },
        {
          method: 'memoryProviders.updateProjectDocument',
          params: {
            providerId: 'fake-mem',
            projectKey: 'proj-b',
            documentId: docB,
            content: 'tampered'
          }
        },
        {
          method: 'memoryProviders.deleteProjectDocument',
          params: { providerId: 'fake-mem', projectKey: 'proj-b', documentId: docB }
        },
        {
          method: 'memoryProviders.getProjectDocument',
          params: { providerId: 'fake-mem', projectKey: 'proj-b', documentId: docB }
        },
        {
          method: 'memoryProviders.bindProjectKb',
          params: {
            providerId: 'fake-mem',
            projectKey: 'proj-a',
            botId: 'bot-b',
            permission: 'rw'
          }
        },
        {
          method: 'memoryProviders.bindProjectKb',
          params: {
            providerId: 'fake-mem',
            projectKey: 'proj-a',
            botId: 'bot-a',
            kbId: 'kb-proj-b',
            permission: 'rw'
          }
        }
      ]
      for (const attempt of attempts) {
        const result = await asA(attempt.method, attempt.params)
        expect(result.ok).toBe(false)
        expect(JSON.stringify(result)).not.toContain(markerB)
      }
      for (const attempt of [
        {
          method: 'memoryProviders.listProjectDocuments',
          params: { providerId: 'fake-mem', projectKey: 'proj-a' }
        },
        {
          method: 'memoryProviders.updateProjectDocument',
          params: {
            providerId: 'fake-mem',
            projectKey: 'proj-a',
            documentId: docA,
            content: 'tampered'
          }
        },
        {
          method: 'memoryProviders.deleteProjectDocument',
          params: { providerId: 'fake-mem', projectKey: 'proj-a', documentId: docA }
        },
        {
          method: 'memoryProviders.bindProjectKb',
          params: {
            providerId: 'fake-mem',
            projectKey: 'proj-b',
            botId: 'bot-a',
            permission: 'rw'
          }
        },
        {
          method: 'memoryProviders.bindProjectKb',
          params: {
            providerId: 'fake-mem',
            projectKey: 'proj-b',
            botId: 'bot-b',
            kbId: 'kb-proj-a',
            permission: 'rw'
          }
        }
      ]) {
        const result = await asB(String(attempt.method), attempt.params)
        expect(result.ok).toBe(false)
        expect(JSON.stringify(result)).not.toContain(markerA)
      }
      expect(projectSnapshot(h, 'proj-b')).toBe(snapshotB)
      expect(JSON.stringify(h.bots[1]!.externalMemory?.linkedProjectKeys ?? [])).toBe(linkedB)
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])

      const boundA = await asA('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        botId: 'bot-a',
        kbId: 'kb-proj-a',
        permission: 'rw'
      })
      expect(boundA).toMatchObject({ ok: true, result: { bound: true } })
      const updatedA = await asA('memoryProviders.updateProjectDocument', {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        documentId: docA,
        content: `${markerA}-updated`
      })
      expect(updatedA).toMatchObject({
        ok: true,
        result: { document: { documentId: docA, content: `${markerA}-updated` } }
      })
      const readA = await asA('memoryProviders.listProjectDocuments', {
        providerId: 'fake-mem',
        projectKey: 'proj-a'
      })
      expect(JSON.stringify(readA)).toContain(`${markerA}-updated`)
      expect(JSON.stringify(readA)).not.toContain(markerB)

      const boundB = await asB('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-b',
        botId: 'bot-b',
        permission: 'rw'
      })
      expect(boundB).toMatchObject({ ok: true, result: { bound: true } })
      const readB = await asB('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        projectKey: 'proj-b',
        documentId: docB
      })
      expect(readB).toMatchObject({
        ok: true,
        result: { document: { documentId: docB, content: markerB } }
      })
    } finally {
      await h.cleanup()
    }
  })

  it('rejects cross-provider bank management and sync writes for self and target bots', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-a', 'proj-a')
      await grant(h, 'bot-b', 'proj-b')
      await grant(h, 'bot-normal', 'proj-b')
      const asA = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_A })
      const asB = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_B })
      h.replaceBot('bot-a', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, providerId: 'legacy-mem' }
      }))
      const callsBefore = h.fake.calls.length
      for (const result of [
        await asA('memoryProviders.bindProjectKb', {
          providerId: 'fake-mem',
          projectKey: 'proj-a',
          botId: 'bot-a'
        })
      ]) {
        expect(result.ok).toBe(false)
        expect(JSON.stringify(result)).toContain('configured for memory provider')
      }
      expect(h.fake.calls.length).toBe(callsBefore)

      h.replaceBot('bot-normal', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, providerId: 'legacy-mem' }
      }))
      const targetMismatch = await asB('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-b',
        botId: 'bot-normal'
      })
      expect(targetMismatch.ok).toBe(false)
      expect(JSON.stringify(targetMismatch)).toContain('configured for memory provider')
      expect(h.bots[3]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])
      expect(h.fake.calls.length).toBe(callsBefore)

      h.replaceBot('bot-b', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, providerId: 'legacy-mem' }
      }))
      const ownerSync = await h.call(
        'memoryProviders.syncProjectKb',
        {
          providerId: 'fake-mem',
          projectKey: 'proj-b',
          directory: h.dirB,
          linkBot: true,
          botId: 'bot-b'
        },
        DESKTOP_RPC_CALLER
      )
      expect(ownerSync.ok).toBe(false)
      expect(JSON.stringify(ownerSync)).toContain('configured for memory provider')
      expect(h.fake.calls.length).toBe(callsBefore)

      await setDelegation(h, 'bot-a')
      const delegatedSync = await h.call(
        'memoryProviders.syncProjectKb',
        {
          providerId: 'fake-mem',
          callerSessionId: CHAT_A,
          projectKey: 'proj-a',
          directory: h.dirA,
          linkBot: true,
          botId: 'bot-a'
        },
        PRBOT_CALLER,
        { sessionId: CHAT_A }
      )
      expect(delegatedSync.ok).toBe(false)
      expect(JSON.stringify(delegatedSync)).toContain('configured for memory provider')
      expect(h.fake.calls.length).toBe(callsBefore)
    } finally {
      await h.cleanup()
    }
  })

  it('blocks ordinary, worker, and delegated non-PRBot callers from management actions without provider writes', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-a', 'proj-a')
      await setDelegation(h, 'bot-normal')
      const normalSync = await h.call(
        'memoryProviders.syncProjectKb',
        {
          providerId: 'fake-mem',
          directory: h.dirA,
          projectKey: 'proj-a',
          linkBot: true,
          actingBotId: 'bot-normal',
          callerSessionId: CHAT_NORMAL,
          botId: 'bot-normal'
        },
        PRBOT_CALLER,
        { sessionId: CHAT_NORMAL }
      )
      expect(normalSync.ok).toBe(false)
      const normalBind = await h.call(
        'memoryProviders.bindProjectKb',
        { providerId: 'fake-mem', projectKey: 'proj-a', botId: 'bot-normal' },
        PRBOT_CALLER,
        { sessionId: CHAT_NORMAL }
      )
      expect(normalBind.ok).toBe(false)
      const workerBind = await h.call(
        'memoryProviders.bindProjectKb',
        { providerId: 'fake-mem', projectKey: 'proj-a', botId: 'bot-a' },
        PRBOT_CALLER,
        { sessionId: WORKER_A }
      )
      expect(workerBind.ok).toBe(false)
      const workerSync = await h.call(
        'memoryProviders.syncProjectKb',
        {
          providerId: 'fake-mem',
          directory: h.dirA,
          projectKey: 'proj-a',
          linkBot: true,
          actingBotId: 'bot-a',
          callerSessionId: WORKER_A,
          botId: 'bot-a'
        },
        PRBOT_CALLER,
        { sessionId: WORKER_A }
      )
      expect(workerSync.ok).toBe(false)
      const legacyManagementCalls: [string, Record<string, unknown>][] = [
        ['memoryProviders.createProjectKb', { providerId: 'fake-mem' }],
        ['memoryProviders.listProjectKbs', { providerId: 'fake-mem', projectKey: 'proj-a' }],
        [
          'memoryProviders.createProjectDocument',
          { providerId: 'fake-mem', projectKey: 'proj-a', title: 'denied', content: 'denied' }
        ],
        ['memoryProviders.listProjectDocuments', { providerId: 'fake-mem', projectKey: 'proj-a' }],
        [
          'memoryProviders.getProjectDocument',
          { providerId: 'fake-mem', projectKey: 'proj-a', documentId: 'doc-1' }
        ],
        [
          'memoryProviders.updateProjectDocument',
          {
            providerId: 'fake-mem',
            projectKey: 'proj-a',
            documentId: 'doc-1',
            content: 'denied'
          }
        ],
        [
          'memoryProviders.deleteProjectDocument',
          { providerId: 'fake-mem', projectKey: 'proj-a', documentId: 'doc-1' }
        ],
        [
          'memoryProviders.deleteProjectKb',
          { providerId: 'fake-mem', projectKey: 'proj-a', kbId: 'kb-proj-a' }
        ],
        [
          'memoryProviders.bindProjectKb',
          { providerId: 'fake-mem', projectKey: 'proj-a', botId: 'bot-normal' }
        ],
        [
          'memoryProviders.unbindProjectKb',
          { providerId: 'fake-mem', projectKey: 'proj-a', botId: 'bot-normal' }
        ]
      ]
      for (const sessionId of [CHAT_NORMAL, WORKER_A]) {
        for (const [method, params] of legacyManagementCalls) {
          const result = await h.call(method, params, PRBOT_CALLER, { sessionId })
          expect(result.ok).toBe(false)
        }
      }
      expect(h.fake.calls.every((call) => call.method === 'listLinkedKBs')).toBe(true)
      expect(h.fake.kbs.size).toBe(0)
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])

      const asA = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_A })
      const legal = await asA('memoryProviders.createProjectKb', {
        providerId: 'fake-mem'
      })
      expect(legal).toMatchObject({ ok: true, result: { supported: true } })
    } finally {
      await h.cleanup()
    }
  })
})
