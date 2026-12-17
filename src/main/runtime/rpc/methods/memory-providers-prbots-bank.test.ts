import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { DESKTOP_RPC_CALLER } from '../callers/rpc-caller-identity'
import {
  CHAT_A,
  CHAT_B,
  CHAT_C,
  CHAT_NORMAL,
  PRBOT_CALLER,
  WORKER_A,
  cleanupPrBotTestResources,
  documentFromRpc,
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

describe('memoryProviders PRBot project knowledge and zero-KB lifecycle', () => {
  it('binds and unbinds a project Bank for a bot, retains documents, and removes worker recall access', async () => {
    const h = await setupHarness()
    try {
      const dirA = h.dirA
      const { projectKey } = await h.service.scopeResolver.resolveProjectKeyForDirectory(dirA)
      await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-b', projectKey },
        DESKTOP_RPC_CALLER
      )
      const asB = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_B })
      const created = await asB('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        botId: 'bot-b',
        projectKey,
        title: 'Shared Handbook',
        content: 'shared knowledge'
      })
      expect(created).toMatchObject({ ok: true, result: { supported: true } })
      const docId = documentFromRpc(created).documentId

      const bound = await asB('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        botId: 'bot-b',
        projectKey,
        permission: 'ro'
      })
      expect(bound).toMatchObject({
        ok: true,
        result: { supported: true, bound: true, providerId: 'fake-mem', botId: 'bot-b', projectKey }
      })
      expect(h.bots[1]!.externalMemory?.linkedProjectKeys).toContain(projectKey)
      expect([...h.fake.kbs.values()][0]!.linked.get('bot-b')).toBe('ro')

      const workerBinding = await h.service.bindWorkerMemory({
        sessionId: 'worker-b-shared',
        dispatchId: 'dispatch-b',
        botId: 'bot-b',
        kind: 'structured',
        agent: 'codex',
        worktreeId: dirA,
        launchDirectory: dirA
      })
      const linkedTools = await h.service.resolveWorkerMemoryTools({
        binding: workerBinding,
        provider: 'codex',
        workspaceId: dirA,
        launchDirectory: dirA
      })
      expect(linkedTools.servers.length).toBeGreaterThan(0)

      const unbound = await asB('memoryProviders.unbindProjectKb', {
        providerId: 'fake-mem',
        botId: 'bot-b',
        projectKey
      })
      expect(unbound).toMatchObject({
        ok: true,
        result: { supported: true, unlinked: true, botId: 'bot-b', projectKey }
      })
      expect(h.bots[1]!.externalMemory?.linkedProjectKeys ?? []).not.toContain(projectKey)
      expect([...h.fake.kbs.values()][0]!.linked.has('bot-b')).toBe(false)

      const docAfterUnbind = await asB('memoryProviders.listProjectDocuments', {
        providerId: 'fake-mem',
        projectKey
      })
      expect(docAfterUnbind).toMatchObject({
        ok: true,
        result: {
          supported: true,
          documents: [expect.objectContaining({ documentId: docId, title: 'Shared Handbook' })]
        }
      })

      const unlinkedTools = await h.service.resolveWorkerMemoryTools({
        binding: workerBinding,
        provider: 'codex',
        workspaceId: dirA,
        launchDirectory: dirA
      })
      expect(unlinkedTools.servers).toEqual([])
      expect(
        await h.service.scopeResolver.resolve(
          { sessionId: 'worker-b-shared', workspaceId: dirA, launchDirectory: dirA },
          'runtime'
        )
      ).toBeNull()
    } finally {
      await h.cleanup()
    }
  })

  it('reports unsupported provider document and KB capabilities as explicit degradation and redacts provider secrets', async () => {
    const h = await setupHarness()
    try {
      await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      const asA = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_A })
      const legacyDocs = await asA('memoryProviders.listProjectDocuments', {
        providerId: 'legacy-mem',
        projectKey: 'proj-a'
      })
      expect(legacyDocs).toMatchObject({
        ok: true,
        result: {
          supported: false,
          documents: [],
          degradedReason: 'provider_missing_shared_knowledge_docs'
        }
      })
      const legacyDelete = await asA('memoryProviders.deleteProjectKb', {
        providerId: 'legacy-mem',
        projectKey: 'proj-a'
      })
      expect(legacyDelete).toMatchObject({
        ok: true,
        result: {
          supported: false,
          deleted: false,
          degradedReason: 'provider_missing_shared_knowledge_delete_kb'
        }
      })
      const noShared = await asA('memoryProviders.bindProjectKb', {
        providerId: 'no-shared',
        botId: 'bot-a',
        projectKey: 'proj-a'
      })
      expect(noShared).toMatchObject({
        ok: true,
        result: {
          supported: false,
          bound: false,
          degradedReason: 'provider_missing_shared_knowledge'
        }
      })

      await h.service.credentialStore.setAdminSecrets('fake-mem', { root_key: 'rk_secret_123' })
      await h.service.credentialStore.setBotSecrets('bot-a', 'fake-mem', {
        bot_key: 'bk_secret_999'
      })
      h.fake.secretLeak.value = 'leaked-secret-marker'
      const failed = await asA('memoryProviders.listProjectDocuments', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        projectKey: 'proj-a'
      })
      expect(failed.ok).toBe(false)
      const text = JSON.stringify(failed)
      expect(text).toContain('upstream failure')
      expect(text).not.toContain('rk_secret_123')
      expect(text).not.toContain('bk_secret_999')
    } finally {
      await h.cleanup()
    }
  })

  it('rejects cross-project PRBot document and Bank mutations before any provider mutation', async () => {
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

      const docA = await asA('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        title: 'Alpha doc',
        content: 'alpha confidential content'
      })
      expect(docA.ok).toBe(true)
      const docB = await asB('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        title: 'Beta doc',
        content: 'beta confidential content'
      })
      expect(docB.ok).toBe(true)
      const betaDoc = documentFromRpc(docB)

      const snapshot = () =>
        JSON.stringify(
          [...h.fake.kbs.values()].map((kb) => ({
            kbId: kb.kbId,
            projectKey: kb.projectKey,
            linked: [...kb.linked.entries()],
            documents: [...kb.documents.values()]
          }))
        )
      const before = snapshot()
      const callsBefore = h.fake.calls.length

      const update = await asA('memoryProviders.updateProjectDocument', {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        kbId: betaDoc.kbId,
        documentId: betaDoc.documentId,
        title: 'Hijacked'
      })
      const remove = await asA('memoryProviders.deleteProjectDocument', {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        kbId: betaDoc.kbId,
        documentId: betaDoc.documentId
      })
      const deleteKb = await asA('memoryProviders.deleteProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        kbId: betaDoc.kbId
      })
      const bind = await asA('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        kbId: betaDoc.kbId,
        permission: 'rw'
      })
      const unbind = await asA('memoryProviders.unbindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        kbId: betaDoc.kbId
      })
      expect([update.ok, remove.ok, deleteKb.ok, bind.ok, unbind.ok]).toEqual([
        false,
        false,
        false,
        false,
        false
      ])
      expect(snapshot()).toBe(before)
      const attemptedMethods = h.fake.calls.slice(callsBefore).map((call) => call.method)
      expect(
        attemptedMethods.every((method) => ['getDocument', 'listLinkedKBs'].includes(method))
      ).toBe(true)
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])
      expect(h.bots[1]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])

      await h.call('memoryProviders.revokePrBotProject', { botId: 'bot-a' }, DESKTOP_RPC_CALLER)
      const afterRevoke = await asA('memoryProviders.deleteProjectDocument', {
        providerId: 'fake-mem',
        documentId: documentFromRpc(docA).documentId
      })
      expect(afterRevoke.ok).toBe(false)
      expect(snapshot()).toBe(before)
    } finally {
      await h.cleanup()
    }
  })

  it('closes the zero-KB, zero-link PRBot lifecycle through host RPCs while isolating adjacent projects', async () => {
    const h = await setupHarness()
    try {
      expect(h.fake.kbs.size).toBe(0)
      await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-c', projectKey: 'proj-zero' },
        DESKTOP_RPC_CALLER
      )
      await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      const asC = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_C })
      const asA = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_A })

      const createdKb = await asC('memoryProviders.createProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C
      })
      expect(createdKb).toMatchObject({
        ok: true,
        result: {
          supported: true,
          projectKey: 'proj-zero',
          kbId: 'kb-proj-zero',
          created: true
        }
      })
      const listedKb = await asC('memoryProviders.listProjectKbs', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C
      })
      expect(listedKb).toMatchObject({
        ok: true,
        result: {
          supported: true,
          kbs: [{ projectKey: 'proj-zero', kbId: 'kb-proj-zero', linkedBotIds: [] }]
        }
      })

      const createdDoc = await asC('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C,
        title: 'Zero guide',
        content: 'zero project unique marker'
      })
      expect(createdDoc).toMatchObject({
        ok: true,
        result: {
          supported: true,
          document: {
            projectKey: 'proj-zero',
            kbId: 'kb-proj-zero',
            title: 'Zero guide'
          }
        }
      })
      const docZero = documentFromRpc(createdDoc)
      const fetched = await asC('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C,
        documentId: docZero.documentId
      })
      expect(fetched).toMatchObject({
        ok: true,
        result: { supported: true, document: { documentId: docZero.documentId } }
      })
      const updated = await asC('memoryProviders.updateProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C,
        documentId: docZero.documentId,
        content: 'zero project updated marker'
      })
      expect(updated).toMatchObject({
        ok: true,
        result: { supported: true, document: { content: 'zero project updated marker' } }
      })

      const bound = await asC('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C,
        kbId: 'kb-proj-zero',
        permission: 'rw'
      })
      expect(bound).toMatchObject({
        ok: true,
        result: { supported: true, bound: true, projectKey: 'proj-zero', botId: 'bot-c' }
      })
      expect(h.fake.kbs.get('kb-proj-zero')!.linked.get('bot-c')).toBe('rw')
      expect(h.bots.find((bot) => bot.id === 'bot-c')!.externalMemory?.linkedProjectKeys).toEqual([
        'proj-zero'
      ])
      const snapshot = () =>
        JSON.stringify(
          [...h.fake.kbs.values()].map((kb) => ({
            kbId: kb.kbId,
            linked: [...kb.linked.entries()],
            documents: [...kb.documents.entries()]
          }))
        )
      const beforeDenied = snapshot()
      const callsBeforeDenied = h.fake.calls.length
      const deniedWrites = [
        ['memoryProviders.listProjectDocuments', { providerId: 'fake-mem' }],
        [
          'memoryProviders.getProjectDocument',
          { providerId: 'fake-mem', documentId: docZero.documentId }
        ],
        [
          'memoryProviders.createProjectDocument',
          { providerId: 'fake-mem', title: 'Illegal', content: 'ILLEGAL-WRITE' }
        ],
        [
          'memoryProviders.updateProjectDocument',
          { providerId: 'fake-mem', documentId: docZero.documentId, content: 'ILLEGAL-UPDATE' }
        ],
        [
          'memoryProviders.deleteProjectDocument',
          { providerId: 'fake-mem', documentId: docZero.documentId }
        ],
        ['memoryProviders.deleteProjectKb', { providerId: 'fake-mem', kbId: 'kb-proj-zero' }],
        ['memoryProviders.bindProjectKb', { providerId: 'fake-mem', kbId: 'kb-proj-zero' }],
        ['memoryProviders.unbindProjectKb', { providerId: 'fake-mem', kbId: 'kb-proj-zero' }]
      ] as const
      for (const [method, baseParams] of deniedWrites) {
        const normal = await h.call(
          method,
          { ...baseParams, callerSessionId: CHAT_NORMAL },
          PRBOT_CALLER,
          { sessionId: CHAT_NORMAL }
        )
        expect(normal.ok, `normal bot ${method}`).toBe(false)
        expect(JSON.stringify(normal)).not.toContain('ILLEGAL-')
        const worker = await h.call(
          method,
          { ...baseParams, callerSessionId: WORKER_A },
          PRBOT_CALLER,
          { sessionId: WORKER_A }
        )
        expect(worker.ok, `worker ${method}`).toBe(false)
        expect(JSON.stringify(worker)).not.toContain('ILLEGAL-')
      }
      expect(snapshot()).toBe(beforeDenied)
      expect(h.fake.calls.length).toBe(callsBeforeDenied)
      const prbotStillManages = await asC('memoryProviders.updateProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C,
        documentId: docZero.documentId,
        content: 'zero project PRBot update after rw bind'
      })
      expect(prbotStillManages).toMatchObject({
        ok: true,
        result: {
          supported: true,
          document: { content: 'zero project PRBot update after rw bind' }
        }
      })

      const unbound = await asC('memoryProviders.unbindProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C,
        kbId: 'kb-proj-zero'
      })
      expect(unbound).toMatchObject({
        ok: true,
        result: { supported: true, unlinked: true, projectKey: 'proj-zero', botId: 'bot-c' }
      })
      expect(h.fake.kbs.get('kb-proj-zero')!.linked.has('bot-c')).toBe(false)
      expect(h.bots.find((bot) => bot.id === 'bot-c')!.externalMemory?.linkedProjectKeys).toEqual(
        []
      )
      const retained = await asC('memoryProviders.listProjectDocuments', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C
      })
      expect(retained).toMatchObject({
        ok: true,
        result: {
          supported: true,
          documents: [expect.objectContaining({ documentId: docZero.documentId })]
        }
      })

      const createdKbA = await asA('memoryProviders.createProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A
      })
      expect(createdKbA).toMatchObject({
        ok: true,
        result: { supported: true, projectKey: 'proj-a', kbId: 'kb-proj-a', created: true }
      })
      const docA = await asA('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        title: 'Alpha secret',
        content: 'ALPHA-ADJACENT-ONLY'
      })
      expect(docA.ok).toBe(true)
      const docAId = documentFromRpc(docA).documentId
      const cList = await asC('memoryProviders.listProjectKbs', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C
      })
      expect(JSON.stringify(cList)).not.toContain('proj-a')
      const cGetA = await asC('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C,
        documentId: docAId
      })
      expect(cGetA).toMatchObject({
        ok: true,
        result: { supported: true, document: null }
      })
      expect(JSON.stringify(cGetA)).not.toContain('ALPHA-ADJACENT-ONLY')
      const cCrossProject = await asC('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C,
        projectKey: 'proj-a',
        documentId: docAId
      })
      expect(cCrossProject.ok).toBe(false)
      const cDocs = await asC('memoryProviders.listProjectDocuments', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C
      })
      expect(JSON.stringify(cDocs)).not.toContain('ALPHA-ADJACENT-ONLY')

      const deletedDoc = await asC('memoryProviders.deleteProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C,
        documentId: docZero.documentId
      })
      expect(deletedDoc).toMatchObject({ ok: true, result: { supported: true, deleted: true } })
      const deletedKb = await asC('memoryProviders.deleteProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_C,
        kbId: 'kb-proj-zero'
      })
      expect(deletedKb).toMatchObject({ ok: true, result: { supported: true, deleted: true } })

      const normalList = await h.call(
        'memoryProviders.listProjectKbs',
        { providerId: 'fake-mem', callerSessionId: CHAT_NORMAL },
        PRBOT_CALLER,
        { sessionId: CHAT_NORMAL }
      )
      expect(normalList.ok).toBe(false)
      expect(JSON.stringify(normalList)).toContain('not an authorized PRBot')
      const normalCreateKb = await h.call(
        'memoryProviders.createProjectKb',
        { providerId: 'fake-mem', callerSessionId: CHAT_NORMAL },
        PRBOT_CALLER,
        { sessionId: CHAT_NORMAL }
      )
      expect(normalCreateKb.ok).toBe(false)
      const normalSync = await h.call(
        'memoryProviders.syncProjectKb',
        { providerId: 'fake-mem', callerSessionId: CHAT_NORMAL, directory: h.dirA },
        PRBOT_CALLER,
        { sessionId: CHAT_NORMAL }
      )
      expect(normalSync.ok).toBe(false)
      const workerList = await h.call(
        'memoryProviders.listProjectKbs',
        { providerId: 'fake-mem', callerSessionId: WORKER_A },
        PRBOT_CALLER,
        { sessionId: WORKER_A }
      )
      expect(workerList.ok).toBe(false)
    } finally {
      await h.cleanup()
    }
  })

  it('binds and unbinds a selected project Bank with shared-document recall isolation', async () => {
    const h = await setupHarness()
    try {
      const { projectKey } = await h.service.scopeResolver.resolveProjectKeyForDirectory(h.dirB)
      await h.call(
        'memoryProviders.grantPrBotProject',
        { botId: 'bot-b', projectKey },
        DESKTOP_RPC_CALLER
      )
      const asB = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_B })
      const shared = `shared recall ${randomUUID()}`
      const created = await asB('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        botId: 'bot-b',
        projectKey,
        title: 'Shared recall document',
        content: shared
      })
      expect(created).toMatchObject({ ok: true, result: { supported: true } })
      const documentId = documentFromRpc(created).documentId
      const recallAs = (botId: string) =>
        h.fake.provider.recall({
          ctx: {
            botId,
            botName: botId,
            actorId: 'test-actor',
            projectKey,
            sessionId: `recall-${botId}`,
            lineageRootId: `recall-${botId}`,
            sessionRole: 'worker-dispatch',
            permissions: {
              botPrivate: 'none',
              botProject: 'none',
              projectShared: 'ro',
              sessionScratch: 'none'
            }
          },
          query: 'shared recall'
        })

      expect((await recallAs('bot-b')).items).toEqual([])
      expect((await recallAs('bot-normal')).items).toEqual([])
      const bindB = await asB('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        botId: 'bot-b',
        projectKey,
        permission: 'ro'
      })
      expect(bindB).toMatchObject({
        ok: true,
        result: { supported: true, bound: true, botId: 'bot-b' }
      })
      expect((await recallAs('bot-b')).items.map((item) => item.content)).toContain(shared)
      expect((await recallAs('bot-normal')).items).toEqual([])

      const bindNormal = await asB('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        botId: 'bot-normal',
        projectKey,
        permission: 'ro'
      })
      expect(bindNormal).toMatchObject({
        ok: true,
        result: { supported: true, bound: true, botId: 'bot-normal' }
      })
      expect((await recallAs('bot-normal')).items.map((item) => item.content)).toContain(shared)
      expect(h.bots[1]!.externalMemory?.linkedProjectKeys).toContain(projectKey)
      expect(h.bots[3]!.externalMemory?.linkedProjectKeys).toContain(projectKey)

      const crossProjectTarget = await asB('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        botId: 'bot-a',
        projectKey,
        permission: 'ro'
      })
      expect(crossProjectTarget.ok).toBe(false)
      expect(JSON.stringify(crossProjectTarget)).toContain('does not belong to project')

      const unbindB = await asB('memoryProviders.unbindProjectKb', {
        providerId: 'fake-mem',
        botId: 'bot-b',
        projectKey
      })
      expect(unbindB).toMatchObject({
        ok: true,
        result: { supported: true, unlinked: true, botId: 'bot-b' }
      })
      expect((await recallAs('bot-b')).items).toEqual([])
      expect((await recallAs('bot-normal')).items.map((item) => item.content)).toContain(shared)
      const source = await asB('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        botId: 'bot-b',
        projectKey,
        documentId
      })
      expect(source).toMatchObject({
        ok: true,
        result: { supported: true, document: { content: shared } }
      })
      expect(h.fake.calls.some((entry) => entry.method === 'write')).toBe(false)
      expect(h.bots[1]!.externalMemory?.linkedProjectKeys ?? []).not.toContain(projectKey)
      expect(h.bots[3]!.externalMemory?.linkedProjectKeys).toContain(projectKey)

      const normalBind = await h.call(
        'memoryProviders.bindProjectKb',
        { providerId: 'fake-mem', botId: 'bot-normal', projectKey, callerSessionId: CHAT_NORMAL },
        PRBOT_CALLER,
        { sessionId: CHAT_NORMAL }
      )
      expect(normalBind.ok).toBe(false)
    } finally {
      await h.cleanup()
    }
  })
})
