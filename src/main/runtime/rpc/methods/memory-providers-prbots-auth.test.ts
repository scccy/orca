import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../callers/rpc-caller-identity'
import { rm } from 'node:fs/promises'
import {
  CHAT_A,
  CHAT_B,
  CHAT_NORMAL,
  PRBOT_CALLER,
  WORKER_A,
  cleanupPrBotTestResources,
  documentFromRpc,
  installFakeEncryptedSecretStore,
  listProjectsFromRpc,
  resetPrBotTestStore
} from './memory-providers-prbots-kb-fixtures'
import { setupHarness } from './memory-providers-prbots-kb-harness.test-fixture'

beforeEach(() => {
  resetPrBotTestStore()
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await cleanupPrBotTestResources()
})

describe('memoryProviders PRBot project authorization and project knowledge', () => {
  const tempDirs: string[] = []
  let resetStore: (() => void) | null = null

  beforeEach(() => {
    resetStore = installFakeEncryptedSecretStore()
  })

  afterEach(async () => {
    resetStore?.()
    resetStore = null
    setStructuredAgentSessionHost(null)
    await Promise.all(
      tempDirs.splice(0).map((entry) => rm(entry, { recursive: true, force: true }))
    )
  })

  it('lets the owner grant one project per PRBot and many PRBots per project while preserving conflicts', async () => {
    const h = await setupHarness()
    try {
      const empty = await h.call('memoryProviders.listPrBots', {}, DESKTOP_RPC_CALLER)
      expect(empty).toMatchObject({ ok: true, result: { projects: [] } })

      const cliList = await h.call('memoryProviders.listPrBots', {}, LOCAL_CLI_RPC_CALLER)
      expect(cliList.ok).toBe(false)

      const grantA = await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      expect(grantA).toMatchObject({
        ok: true,
        result: { created: true, project: { botId: 'bot-a', projectKey: 'proj-a' } }
      })
      const grantB = await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-b', projectKey: 'proj-b' },
        DESKTOP_RPC_CALLER
      )
      expect(grantB).toMatchObject({
        ok: true,
        result: { created: true, project: { botId: 'bot-b', projectKey: 'proj-b' } }
      })
      const sameIdempotent = await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      expect(sameIdempotent).toMatchObject({ ok: true, result: { created: false } })

      const conflict = await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-b', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      expect(conflict.ok).toBe(false)
      expect(JSON.stringify(conflict)).toContain('already authorized for another project')

      // Multiple PRBots may manage the same project.
      const secondOnProjectA = await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-c', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      expect(secondOnProjectA).toMatchObject({
        ok: true,
        result: { created: true, project: { botId: 'bot-c', projectKey: 'proj-a' } }
      })

      const listed = await h.call('memoryProviders.listPrBots', {}, DESKTOP_RPC_CALLER)
      expect(listed.ok).toBe(true)
      expect(listProjectsFromRpc(listed)).toMatchObject([
        { botId: 'bot-a', projectKey: 'proj-a', botName: 'Alpha PRBot' },
        { botId: 'bot-b', projectKey: 'proj-b', botName: 'Beta PRBot' },
        { botId: 'bot-c', projectKey: 'proj-a', botName: 'Gamma PRBot' }
      ])
      expect(JSON.stringify(listed)).not.toContain('bot-normal')

      const wrongRevoke = await h.call(
        'memoryProviders.revokePrBotProject',
        { botId: 'bot-b', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      expect(wrongRevoke.ok).toBe(false)
      const revoked = await h.call(
        'memoryProviders.revokePrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      expect(revoked).toMatchObject({
        ok: true,
        result: { revoked: true, projectKey: 'proj-a' }
      })
      const missingBot = await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'ghost', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      expect(missingBot.ok).toBe(false)
    } finally {
      await h.cleanup()
    }
  })

  it('authenticates PRBot project and document operations from the trusted bot chat and rejects replay after revocation', async () => {
    const h = await setupHarness()
    try {
      await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-b', projectKey: 'proj-b' },
        DESKTOP_RPC_CALLER
      )
      const asA = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_A })
      const asB = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_B })

      const createdA = await asA('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        projectKey: 'proj-a',
        title: 'Alpha Guide',
        content: 'alpha body'
      })
      expect(createdA).toMatchObject({
        ok: true,
        result: {
          supported: true,
          document: { projectKey: 'proj-a', kbId: 'kb-proj-a', title: 'Alpha Guide' }
        }
      })
      const createdB = await asB('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_B,
        projectKey: 'proj-b',
        title: 'Beta Guide',
        content: 'beta body'
      })
      expect(createdB).toMatchObject({
        ok: true,
        result: { supported: true, document: { projectKey: 'proj-b' } }
      })
      const docA = documentFromRpc(createdA)

      const listedA = await asA('memoryProviders.listProjectDocuments', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        projectKey: 'proj-a'
      })
      expect(listedA).toMatchObject({
        ok: true,
        result: {
          supported: true,
          documents: [
            expect.objectContaining({ documentId: docA.documentId, projectKey: 'proj-a' })
          ]
        }
      })
      expect(JSON.stringify(listedA)).not.toContain('Beta Guide')

      const updated = await asA('memoryProviders.updateProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        projectKey: 'proj-a',
        documentId: docA.documentId,
        title: 'Alpha Guide v2',
        content: 'alpha body v2'
      })
      expect(updated).toMatchObject({
        ok: true,
        result: {
          supported: true,
          document: { documentId: docA.documentId, title: 'Alpha Guide v2' }
        }
      })
      const deleted = await asA('memoryProviders.deleteProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        projectKey: 'proj-a',
        documentId: docA.documentId
      })
      expect(deleted).toMatchObject({ ok: true, result: { supported: true, deleted: true } })
      const missing = await asA('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        projectKey: 'proj-a',
        documentId: docA.documentId
      })
      expect(missing).toMatchObject({ ok: true, result: { supported: true, document: null } })

      const callsBefore = h.fake.calls.length
      const crossProject = await asA('memoryProviders.listProjectDocuments', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        projectKey: 'proj-b'
      })
      expect(crossProject.ok).toBe(false)
      expect(JSON.stringify(crossProject)).toContain('not authorized for the requested project')

      const crossBot = await asA('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        botId: 'bot-b',
        projectKey: 'proj-a',
        title: 'Spoof',
        content: 'no'
      })
      expect(crossBot.ok).toBe(false)

      const normalBot = await h.call(
        'memoryProviders.listProjectDocuments',
        {
          providerId: 'fake-mem',
          callerSessionId: CHAT_NORMAL,
          projectKey: 'proj-b'
        },
        PRBOT_CALLER,
        { sessionId: CHAT_NORMAL }
      )
      expect(normalBot.ok).toBe(false)
      expect(JSON.stringify(normalBot)).toContain('not an authorized PRBot')

      const workerSession = await h.call(
        'memoryProviders.listProjectDocuments',
        {
          providerId: 'fake-mem',
          callerSessionId: WORKER_A,
          projectKey: 'proj-a'
        },
        PRBOT_CALLER,
        { sessionId: WORKER_A }
      )
      expect(workerSession.ok).toBe(false)

      const spoofedBot = await asA('memoryProviders.listProjectDocuments', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        actingBotId: 'bot-b',
        projectKey: 'proj-a'
      })
      expect(spoofedBot.ok).toBe(false)

      const missingSession = await h.call(
        'memoryProviders.listProjectDocuments',
        { providerId: 'fake-mem', callerSessionId: CHAT_A, projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      expect(missingSession.ok).toBe(false)

      const pairedCaller: RpcCallerIdentity = {
        kind: 'paired-device',
        deviceId: 'device-1',
        agent: true
      }
      const pairedCall = await h.call(
        'memoryProviders.listProjectDocuments',
        {
          providerId: 'fake-mem',
          callerSessionId: CHAT_A,
          projectKey: 'proj-a'
        },
        pairedCaller,
        { pairedDeviceId: 'device-1', sessionId: CHAT_A }
      )
      expect(pairedCall.ok).toBe(false)
      expect(h.fake.calls.length).toBe(callsBefore)

      const revoke = await h.call(
        'memoryProviders.revokePrBotProject',
        { botId: 'bot-a' },
        DESKTOP_RPC_CALLER
      )
      expect(revoke).toMatchObject({ ok: true, result: { revoked: true, projectKey: 'proj-a' } })
      const replay = await asA('memoryProviders.listProjectDocuments', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        projectKey: 'proj-a'
      })
      expect(replay.ok).toBe(false)
      expect(h.fake.calls.length).toBe(callsBefore)
      const otherProjectStillWorks = await asB('memoryProviders.listProjectDocuments', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_B,
        projectKey: 'proj-b'
      })
      expect(otherProjectStillWorks).toMatchObject({
        ok: true,
        result: { supported: true }
      })
      expect(JSON.stringify(otherProjectStillWorks)).toContain('Beta Guide')
    } finally {
      await h.cleanup()
    }
  })

  it('serializes concurrent grants so one PRBot never lands on two projects', async () => {
    const h = await setupHarness()
    try {
      const results = await Promise.all([
        h.call(
          'memoryProviders.grantPrBotProject',
          { botId: 'bot-c', projectKey: 'proj-a' },
          DESKTOP_RPC_CALLER
        ),
        h.call(
          'memoryProviders.grantPrBotProject',
          { botId: 'bot-c', projectKey: 'proj-b' },
          DESKTOP_RPC_CALLER
        )
      ])
      expect(results.filter((entry) => entry.ok)).toHaveLength(1)
      expect(JSON.stringify(results.find((entry) => !entry.ok))).toContain(
        'already authorized for another project'
      )
      const listed = await h.call('memoryProviders.listPrBots', {}, DESKTOP_RPC_CALLER)
      expect(listed.ok).toBe(true)
      const entries = listProjectsFromRpc(listed).filter((entry) => entry.botId === 'bot-c')
      expect(entries).toHaveLength(1)
      const winner = String(entries[0]!.projectKey)
      const conflict = await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-c', projectKey: winner === 'proj-a' ? 'proj-b' : 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      expect(conflict.ok).toBe(false)
      const after = await h.call('memoryProviders.listPrBots', {}, DESKTOP_RPC_CALLER)
      expect(
        listProjectsFromRpc(after)
          .filter((entry) => entry.botId === 'bot-c')
          .map((entry) => String(entry.projectKey))
      ).toEqual([winner])
    } finally {
      await h.cleanup()
    }
  })
})
