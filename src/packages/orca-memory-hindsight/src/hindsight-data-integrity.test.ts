import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MockHindsightServer } from './__fixtures__/mock-hindsight-server.js'
import { HindsightMemoryProvider } from './hindsight-provider.js'
import type { MemoryScopeContext } from './memory-provider-spi.js'

const ctx: MemoryScopeContext = {
  botId: 'editor',
  botName: 'Editor',
  actorId: 'actor',
  projectKey: 'orca',
  sessionId: 'session',
  lineageRootId: 'session',
  sessionRole: 'bot-chat',
  permissions: { botPrivate: 'rw', botProject: 'rw', projectShared: 'ro', sessionScratch: 'rw' }
}
const bankId = 'orca::bot::editor'

describe('Hindsight data integrity', () => {
  let server: MockHindsightServer
  let endpoint: string
  let provider: HindsightMemoryProvider

  beforeEach(async () => {
    server = new MockHindsightServer()
    endpoint = await server.start()
    provider = new HindsightMemoryProvider({ adminConfig: { endpoint } })
  })

  afterEach(async () => {
    await server.stop()
  })

  it('rejects cross-bank URIs and wildcards, and never deletes semantic matches', async () => {
    const note = await provider.write({ ctx, content: 'keep this note' })
    const other = `hindsight://orca%3A%3Abot%3A%3Aother/${encodeURIComponent(note.id!)}`
    await expect(provider.forget({ ctx, queryOrUri: other })).rejects.toThrow('current memory bank')
    await expect(provider.write({ ctx, uri: other, content: 'wrong' })).rejects.toThrow(
      'current memory bank'
    )
    await expect(provider.forget({ ctx, queryOrUri: '*' })).rejects.toThrow('exact')
    for (const queryOrUri of ['keep this', 'note::missing']) {
      await expect(provider.forget({ ctx, queryOrUri })).resolves.toEqual({
        ok: true,
        removedCount: 0
      })
    }
    expect(server.requests.some((r) => r.method === 'DELETE' || r.path.endsWith('/recall'))).toBe(
      false
    )
    await expect(provider.forget({ ctx, queryOrUri: note.uri! })).resolves.toEqual({
      ok: true,
      removedCount: 1
    })
    expect(server.banks.get(bankId)?.memories).toHaveLength(0)
  })

  it('checks the next page before deleting an exact ID', async () => {
    const note = await provider.write({ ctx, content: 'late page' })
    const docs = vi.spyOn(provider.client, 'listDocuments')
    docs.mockResolvedValueOnce({ items: [{ id: 'other' }], total: 2 })
    await expect(provider.forget({ ctx, queryOrUri: note.id! })).resolves.toEqual({
      ok: true,
      removedCount: 1
    })
    expect(docs).toHaveBeenLastCalledWith(bankId, { limit: 100, offset: 1 })
  })

  it('keeps separate notes and non-ASCII corrections independently addressable', async () => {
    const first = await provider.write({ ctx, title: '接口规范', content: 'first' })
    const second = await provider.write({ ctx, title: '部署说明', content: 'second' })
    expect(first.id).not.toEqual(second.id)
    const correction = await provider.write({ ctx, content: 'Correction: 接口规范: first version' })
    const other = await provider.write({ ctx, content: 'Correction: 部署说明: independent' })
    const update = await provider.write({ ctx, content: 'Correction: 接口规范: revised' })
    expect(correction.id).not.toEqual(other.id)
    expect(update.id).toEqual(correction.id)
    expect(server.banks.get(bankId)?.memories).toHaveLength(4)
  })

  it('retries a failed retain with the same payload and no lost or duplicate deltas', async () => {
    const attempts: unknown[] = []
    provider = new HindsightMemoryProvider({
      adminConfig: { endpoint },
      fetchImpl: async (url, init) => {
        if (init?.method === 'POST' && String(url).endsWith('/memories')) {
          attempts.push(init.body)
          if (attempts.length === 1) {
            return new Response('not found', { status: 404 })
          }
        }
        return fetch(url, init)
      }
    })
    await provider.afterTurn({
      ctx,
      turnId: '1',
      messages: [{ role: 'user', text: 'first' }],
      outcome: 'in_progress'
    })
    const finish = () =>
      provider.afterTurn({ ctx, turnId: '1', messages: [{ role: 'assistant', text: 'last' }] })
    await expect(finish()).rejects.toMatchObject({ status: 404 })
    await finish()
    expect(attempts).toHaveLength(2)
    expect(attempts[0]).toEqual(attempts[1])
    expect(server.banks.get(bankId)?.memories.map((m) => m.content)).toEqual([
      '[user] first\n\n[assistant] last'
    ])
  })

  it('does not acknowledge a failed write or drop the previous turn when a later turn arrives', async () => {
    const retain = vi.spyOn(provider.client, 'retain')
    retain.mockRejectedValueOnce(new Error('offline'))
    await expect(
      provider.afterTurn({ ctx, turnId: 'a', messages: [{ role: 'user', text: 'one' }] })
    ).rejects.toThrow('offline')
    await provider.afterTurn({ ctx, turnId: 'b', messages: [{ role: 'user', text: 'two' }] })
    expect(server.banks.get(bankId)?.memories.map((m) => m.documentId)).toEqual([
      'turn::session::a',
      'turn::session::b'
    ])
  })

  it('ingests unchanged local files again after backend deletion or a backend switch', async () => {
    const kb = provider.sharedKnowledge
    const { kbId } = await kb.ensureProjectKB({ projectKey: 'orca' })
    const sources = [{ documentId: 'README.md', content: 'unchanged' }]
    await kb.ingestDocSources(kbId, sources)
    server.knowledgeBanks.set(kbId, [])
    expect((await kb.ingestDocSources(kbId, sources)).ingestedCount).toBe(1)
    const second = new MockHindsightServer()
    try {
      const auth = { adminConfig: { endpoint: await second.start() } }
      expect(await kb.listLinkedKBs(auth)).toEqual([])
      await kb.ensureProjectKB({ projectKey: 'orca', ...auth })
      expect((await kb.ingestDocSources(kbId, sources, auth)).ingestedCount).toBe(1)
      expect(second.knowledgeBanks.get(kbId)).toHaveLength(1)
    } finally {
      await second.stop()
    }
  })
})
