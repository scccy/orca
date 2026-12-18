import { randomUUID } from 'node:crypto'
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
  listKbsFromRpc,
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

async function grant(h: Harness, botId: string, projectKey: string): Promise<void> {
  const result = await h.call(
    'memoryProviders.grantPrBotProject',
    { botId, projectKey },
    DESKTOP_RPC_CALLER
  )
  expect(result).toMatchObject({ ok: true })
}

function asPrbot(h: Harness, sessionId: string) {
  return (method: string, params: Record<string, unknown>) =>
    h.call(method, params, PRBOT_CALLER, { sessionId })
}

async function createDocument(
  h: Harness,
  sessionId: string,
  params: Record<string, unknown>
): Promise<{ documentId: string; content: string }> {
  const result = await asPrbot(h, sessionId)('memoryProviders.createProjectDocument', {
    providerId: 'fake-mem',
    callerSessionId: sessionId,
    title: 'Revalidation document',
    content: `content-${randomUUID()}`,
    ...params
  })
  expect(result).toMatchObject({ ok: true, result: { supported: true } })
  return documentFromRpc(result)
}

beforeEach(() => {
  resetPrBotTestStore()
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await cleanupPrBotTestResources()
})

describe('memoryProviders PRBot authorization revalidation', () => {
  it('does not return content when authorization is revoked while listDocuments or getDocument is in flight', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-a', 'proj-a')
      const secret = `ALPHA-SECRET-${randomUUID()}`
      const doc = await createDocument(h, CHAT_A, { content: secret })
      const api = h.fake.provider.sharedKnowledge!

      const originalGet = api.getDocument!
      const getGate = gateProvider(originalGet)
      api.getDocument = getGate.wrapped
      const pendingGet = asPrbot(h, CHAT_A)('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        documentId: doc.documentId
      })
      await getGate.entered
      await h.call(
        'memoryProviders.revokePrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      getGate.release()
      const getResult = await pendingGet
      expect(getResult.ok).toBe(false)
      expect(JSON.stringify(getResult)).not.toContain(secret)
      api.getDocument = originalGet

      await grant(h, 'bot-a', 'proj-a')
      const originalList = api.listDocuments!
      const listGate = gateProvider(originalList)
      api.listDocuments = listGate.wrapped
      const pendingList = asPrbot(h, CHAT_A)('memoryProviders.listProjectDocuments', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A
      })
      await listGate.entered
      await h.call(
        'memoryProviders.revokePrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      listGate.release()
      const listResult = await pendingList
      expect(listResult.ok).toBe(false)
      expect(JSON.stringify(listResult)).not.toContain(secret)
    } finally {
      await h.cleanup()
    }
  })

  it('does not return stale project content when the PRBot authorization switches projects mid-read', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-a', 'proj-a')
      await grant(h, 'bot-b', 'proj-b')
      const secret = `ALPHA-ONLY-${randomUUID()}`
      const doc = await createDocument(h, CHAT_A, { content: secret })
      const api = h.fake.provider.sharedKnowledge!
      const originalGet = api.getDocument!
      const getGate = gateProvider(originalGet)
      api.getDocument = getGate.wrapped
      const pending = asPrbot(h, CHAT_A)('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        documentId: doc.documentId
      })
      await getGate.entered
      await h.call(
        'memoryProviders.revokePrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      await grant(h, 'bot-a', 'proj-b')
      getGate.release()
      const result = await pending
      expect(result.ok).toBe(false)
      expect(JSON.stringify(result)).not.toContain(secret)
    } finally {
      await h.cleanup()
    }
  })

  it('blocks binding and config changes when revoked or switched during ownership checks', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-a', 'proj-a')
      const created = await asPrbot(h, CHAT_A)('memoryProviders.createProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A
      })
      expect(created).toMatchObject({ ok: true, result: { kbId: 'kb-proj-a' } })
      const api = h.fake.provider.sharedKnowledge!
      const originalList = api.listLinkedKBs
      const linksBefore = h.fake.calls.filter((call) => call.method === 'linkBotToProjectKB').length

      const revokeGate = gateProvider(originalList)
      api.listLinkedKBs = revokeGate.wrapped
      const pendingRevoke = asPrbot(h, CHAT_A)('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        kbId: 'kb-proj-a',
        permission: 'ro'
      })
      await revokeGate.entered
      await h.call(
        'memoryProviders.revokePrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      revokeGate.release()
      const revokedResult = await pendingRevoke
      expect(revokedResult.ok).toBe(false)
      expect(h.fake.kbs.get('kb-proj-a')!.linked.has('bot-a')).toBe(false)
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys ?? []).not.toContain('proj-a')
      expect(h.fake.calls.filter((call) => call.method === 'linkBotToProjectKB')).toHaveLength(
        linksBefore
      )
      api.listLinkedKBs = originalList

      await grant(h, 'bot-a', 'proj-a')
      const switchGate = gateProvider(originalList)
      api.listLinkedKBs = switchGate.wrapped
      const pendingSwitch = asPrbot(h, CHAT_A)('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        kbId: 'kb-proj-a',
        permission: 'ro'
      })
      await switchGate.entered
      await h.call(
        'memoryProviders.revokePrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      await grant(h, 'bot-a', 'proj-b')
      switchGate.release()
      const switchedResult = await pendingSwitch
      expect(switchedResult.ok).toBe(false)
      expect(h.fake.kbs.get('kb-proj-a')!.linked.has('bot-a')).toBe(false)
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys ?? []).not.toContain('proj-a')
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys ?? []).not.toContain('proj-b')
      expect(h.fake.calls.filter((call) => call.method === 'linkBotToProjectKB')).toHaveLength(
        linksBefore
      )
    } finally {
      await h.cleanup()
    }
  })

  it('revalidates before doc writes and rejects mismatched document ids', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-a', 'proj-a')
      const doc = await createDocument(h, CHAT_A, {})
      const api = h.fake.provider.sharedKnowledge!
      const originalGet = api.getDocument!
      const originalUpdate = api.updateDocument!
      const updatesBefore = h.fake.calls.filter((call) => call.method === 'updateDocument').length

      const updateGate = gateProvider(originalGet)
      api.getDocument = updateGate.wrapped
      const pendingUpdate = asPrbot(h, CHAT_A)('memoryProviders.updateProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        documentId: doc.documentId,
        content: 'must-not-write'
      })
      await updateGate.entered
      await h.call(
        'memoryProviders.revokePrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      updateGate.release()
      const revokedUpdate = await pendingUpdate
      expect(revokedUpdate.ok).toBe(false)
      expect(h.fake.kbs.get('kb-proj-a')!.documents.get(doc.documentId)?.content).toBe(doc.content)
      expect(h.fake.calls.filter((call) => call.method === 'updateDocument')).toHaveLength(
        updatesBefore
      )
      api.getDocument = originalGet

      await grant(h, 'bot-a', 'proj-a')
      api.getDocument = async (input) => {
        const existing = await originalGet(input)
        return existing ? { ...existing, documentId: 'doc-other' } : existing
      }
      const wrongLookup = await asPrbot(h, CHAT_A)('memoryProviders.updateProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        documentId: doc.documentId,
        content: 'must-not-write'
      })
      expect(wrongLookup.ok).toBe(false)
      expect(h.fake.kbs.get('kb-proj-a')!.documents.get(doc.documentId)?.content).toBe(doc.content)
      expect(h.fake.calls.filter((call) => call.method === 'updateDocument')).toHaveLength(
        updatesBefore
      )
      const wrongRead = await asPrbot(h, CHAT_A)('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        documentId: doc.documentId
      })
      expect(wrongRead.ok).toBe(false)
      expect(JSON.stringify(wrongRead)).not.toContain(doc.content)
      api.getDocument = originalGet

      api.updateDocument = async (input) => {
        const updated = await originalUpdate(input)
        return updated ? { ...updated, documentId: 'doc-other' } : updated
      }
      const wrongResponse = await asPrbot(h, CHAT_A)('memoryProviders.updateProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        documentId: doc.documentId,
        content: 'write-with-wrong-response'
      })
      expect(wrongResponse.ok).toBe(false)
      expect(JSON.stringify(wrongResponse)).not.toContain('doc-other')
      api.updateDocument = originalUpdate
    } finally {
      await h.cleanup()
    }
  })

  it('rejects ensured kb ids that do not belong to the authorized project before writing', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-a', 'proj-a')
      const api = h.fake.provider.sharedKnowledge!
      const originalEnsure = api.ensureProjectKB
      api.ensureProjectKB = async () => ({ kbId: 'kb-foreign', created: true })
      const callsBefore = h.fake.calls.length
      const createdDoc = await asPrbot(h, CHAT_A)('memoryProviders.createProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        title: 'should not exist',
        content: 'FOREIGN-KB-SECRET'
      })
      expect(createdDoc.ok).toBe(false)
      expect(h.fake.kbs.get('kb-foreign')).toBeUndefined()
      expect(
        h.fake.calls.slice(callsBefore).filter((call) => call.method === 'createDocument')
      ).toHaveLength(0)

      const createdKb = await asPrbot(h, CHAT_A)('memoryProviders.createProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        projectName: 'Should not return foreign kb'
      })
      expect(createdKb.ok).toBe(false)
      expect(h.fake.kbs.get('kb-foreign')).toBeUndefined()
      api.ensureProjectKB = originalEnsure

      const syncCallsBefore = h.fake.calls.length
      api.ensureProjectKB = async () => ({ kbId: 'kb-foreign', created: true })
      const ownerSync = await h.call(
        'memoryProviders.syncProjectKb',
        {
          providerId: 'fake-mem',
          directory: h.dirB,
          linkBot: true,
          botId: 'bot-b'
        },
        DESKTOP_RPC_CALLER
      )
      expect(ownerSync.ok).toBe(false)
      expect(
        h.fake.calls
          .slice(syncCallsBefore)
          .filter(
            (call) => call.method === 'ingestProjectDocs' || call.method === 'linkBotToProjectKB'
          )
      ).toHaveLength(0)
      api.ensureProjectKB = originalEnsure
    } finally {
      await h.cleanup()
    }
  })

  it('isolates renames and document updates across two projects', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-a', 'proj-a')
      await grant(h, 'bot-b', 'proj-b')
      const asA = asPrbot(h, CHAT_A)
      const asB = asPrbot(h, CHAT_B)
      const createA = await asA('memoryProviders.createProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        projectName: 'Alpha KB'
      })
      const createB = await asB('memoryProviders.createProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_B,
        projectName: 'Beta KB'
      })
      expect(createA).toMatchObject({ ok: true, result: { kbId: 'kb-proj-a' } })
      expect(createB).toMatchObject({ ok: true, result: { kbId: 'kb-proj-b' } })
      await asA('memoryProviders.createProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        projectName: 'Alpha KB Renamed'
      })
      await asB('memoryProviders.createProjectKb', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_B,
        projectName: 'Beta KB Renamed'
      })
      const listA = listKbsFromRpc(
        await asA('memoryProviders.listProjectKbs', {
          providerId: 'fake-mem',
          callerSessionId: CHAT_A
        })
      )
      const listB = listKbsFromRpc(
        await asB('memoryProviders.listProjectKbs', {
          providerId: 'fake-mem',
          callerSessionId: CHAT_B
        })
      )
      expect(listA).toMatchObject([
        { projectKey: 'proj-a', kbId: 'kb-proj-a', name: 'Alpha KB Renamed' }
      ])
      expect(listB).toMatchObject([
        { projectKey: 'proj-b', kbId: 'kb-proj-b', name: 'Beta KB Renamed' }
      ])
      const alphaContent = `alpha-${randomUUID()}`
      const betaContent = `beta-${randomUUID()}`
      const alphaDoc = await createDocument(h, CHAT_A, { content: alphaContent })
      const betaDoc = await createDocument(h, CHAT_B, { content: betaContent })
      const updatedA = await asA('memoryProviders.updateProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        documentId: alphaDoc.documentId,
        content: `${alphaContent}-updated`
      })
      expect(updatedA).toMatchObject({
        ok: true,
        result: { document: { content: `${alphaContent}-updated` } }
      })
      const readA = await asA('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        documentId: alphaDoc.documentId
      })
      expect(readA).toMatchObject({
        ok: true,
        result: { document: { content: `${alphaContent}-updated` } }
      })
      const readB = await asB('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_B,
        documentId: betaDoc.documentId
      })
      expect(readB).toMatchObject({ ok: true, result: { document: { content: betaContent } } })
      const deletedB = await asB('memoryProviders.deleteProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_B,
        documentId: betaDoc.documentId
      })
      expect(deletedB).toMatchObject({ ok: true, result: { deleted: true } })
      const readAAgain = await asA('memoryProviders.getProjectDocument', {
        providerId: 'fake-mem',
        callerSessionId: CHAT_A,
        documentId: alphaDoc.documentId
      })
      expect(readAAgain).toMatchObject({
        ok: true,
        result: { document: { content: `${alphaContent}-updated` } }
      })
    } finally {
      await h.cleanup()
    }
  })

  it('closes legacy syncProjectKb bypasses for delegated, forged, worker, and revoked callers', async () => {
    const h = await setupHarness()
    try {
      await grant(h, 'bot-a', 'proj-a')
      const setDelegation = async (delegateBotId: string) => {
        const result = await h.call(
          'memoryProviders.setDelegation',
          { delegateBotId },
          DESKTOP_RPC_CALLER
        )
        expect(result).toMatchObject({ ok: true })
      }
      const rejectedSync = async (
        params: Record<string, unknown>,
        sessionId: string
      ): Promise<void> => {
        const callsBefore = h.fake.calls.length
        const kbsBefore = h.fake.kbs.size
        const result = await h.call(
          'memoryProviders.syncProjectKb',
          { providerId: 'fake-mem', directory: h.dirA, linkBot: true, ...params },
          PRBOT_CALLER,
          { sessionId }
        )
        expect(result.ok).toBe(false)
        expect(
          h.fake.calls.slice(callsBefore).every((call) => call.method === 'listLinkedKBs')
        ).toBe(true)
        expect(h.fake.kbs.size).toBe(kbsBefore)
      }

      await setDelegation('bot-normal')
      await rejectedSync({ actingBotId: 'bot-normal', botId: 'bot-normal' }, CHAT_NORMAL)
      await setDelegation('bot-b')
      await rejectedSync({ callerSessionId: CHAT_B, botId: 'bot-b' }, CHAT_A)
      await rejectedSync({ actingBotId: 'bot-b', botId: 'bot-b' }, CHAT_A)
      await setDelegation('bot-a')
      await rejectedSync({ actingBotId: 'bot-a', botId: 'bot-a' }, WORKER_A)
      await h.call(
        'memoryProviders.revokePrBotProject',
        { botId: 'bot-a', projectKey: 'proj-a' },
        DESKTOP_RPC_CALLER
      )
      await rejectedSync({ callerSessionId: CHAT_A, botId: 'bot-a' }, CHAT_A)

      await grant(h, 'bot-a', 'proj-a')
      await setDelegation('bot-a')
      const allowed = await h.call(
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
      expect(allowed).toMatchObject({
        ok: true,
        result: { projectKey: 'proj-a', kbId: 'kb-proj-a', linked: true }
      })
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys).toContain('proj-a')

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
      expect(ownerSync).toMatchObject({
        ok: true,
        result: { projectKey: 'proj-b', kbId: 'kb-proj-b', linked: true }
      })
      expect(h.bots[1]!.externalMemory?.linkedProjectKeys).toContain('proj-b')
    } finally {
      await h.cleanup()
    }
  })
})
