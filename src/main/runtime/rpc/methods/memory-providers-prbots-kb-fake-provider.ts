import type { MemoryProvider } from '../../../../shared/memory-providers/memory-provider-interface'
import { makeFakeDocumentMethods } from './memory-providers-prbots-kb-fake-docs'
import type { FakeKb, KnowledgeProviderOptions } from './memory-providers-prbots-kb-fixtures'
import type { SharedKnowledgeProjectKbInfo } from '../../../../shared/memory-providers/memory-provider-schemas'

export function makeKnowledgeProvider(options: KnowledgeProviderOptions = {}): {
  provider: MemoryProvider
  kbs: Map<string, FakeKb>
  calls: { method: string; projectKey?: string; botId?: string }[]
  secretLeak: { value: string | null }
} {
  const providerId = options.id ?? 'fake-mem'
  const kbs = new Map<string, FakeKb>()
  const calls: { method: string; projectKey?: string; botId?: string }[] = []
  const secretLeak: { value: string | null } = { value: null }
  let nextDocument = 1

  const ensureKb = (projectKey: string, kbId?: string): FakeKb => {
    const current = [...kbs.values()].find(
      (kb) => kb.projectKey === projectKey && (kbId === undefined || kb.kbId === kbId)
    )
    if (current) {
      return current
    }
    const created: FakeKb = {
      projectKey,
      kbId: kbId ?? `kb-${projectKey}`,
      name: `KB ${projectKey}`,
      linked: new Map(),
      documents: new Map()
    }
    kbs.set(created.kbId, created)
    return created
  }

  const sharedKnowledge = {
    ensureProjectKB: async (input: { projectKey: string; projectName?: string }) => {
      calls.push({ method: 'ensureProjectKB', projectKey: input.projectKey })
      const existing = [...kbs.values()].find((kb) => kb.projectKey === input.projectKey)
      if (existing) {
        if (input.projectName) {
          existing.name = input.projectName
        }
        return { kbId: existing.kbId, created: false }
      }
      const kb = ensureKb(input.projectKey)
      if (input.projectName) {
        kb.name = input.projectName
      }
      return { kbId: kb.kbId, created: true }
    },
    ingestProjectDocs: async (input: { projectKey: string }) => {
      calls.push({ method: 'ingestProjectDocs', projectKey: input.projectKey })
      return { ingestedCount: 1, skippedCount: 0 }
    },
    linkBotToProjectKB: async (input: {
      botId: string
      projectKey: string
      kbId?: string
      permission?: 'ro' | 'rw'
    }) => {
      calls.push({
        method: 'linkBotToProjectKB',
        projectKey: input.projectKey,
        botId: input.botId
      })
      const kb = ensureKb(input.projectKey, input.kbId)
      kb.linked.set(input.botId, input.permission ?? 'ro')
      return { ok: true }
    },
    unlinkBotFromProjectKB: async (input: { botId: string; projectKey: string; kbId?: string }) => {
      calls.push({
        method: 'unlinkBotFromProjectKB',
        projectKey: input.projectKey,
        botId: input.botId
      })
      const kb = [...kbs.values()].find(
        (candidate) =>
          candidate.projectKey === input.projectKey &&
          (input.kbId === undefined || candidate.kbId === input.kbId)
      )
      if (kb) {
        kb.linked.delete(input.botId)
      }
      return { ok: true }
    },
    listLinkedKBs: async (input: { botId?: string; projectKey?: string }) => {
      calls.push({ method: 'listLinkedKBs', projectKey: input.projectKey, botId: input.botId })
      return [...kbs.values()]
        .filter(
          (kb) =>
            (input.projectKey === undefined || kb.projectKey === input.projectKey) &&
            (input.botId === undefined || kb.linked.has(input.botId))
        )
        .map((kb): SharedKnowledgeProjectKbInfo => ({
          projectKey: kb.projectKey,
          kbId: kb.kbId,
          name: kb.name,
          linkedBotIds: [...kb.linked.keys()],
          docCount: kb.documents.size,
          lastSyncedAt: '2023-11-14T22:13:20.000Z'
        }))
    },
    ...(options.includeDeleteKb === false
      ? {}
      : {
          deleteProjectKB: async (input: { projectKey: string; kbId?: string }) => {
            calls.push({ method: 'deleteProjectKB', projectKey: input.projectKey })
            for (const [id, kb] of kbs) {
              if (
                kb.projectKey === input.projectKey &&
                (input.kbId === undefined || kb.kbId === input.kbId)
              ) {
                kbs.delete(id)
              }
            }
            return { ok: true }
          }
        }),
    ...(options.sharedKnowledgeDocs === false
      ? {}
      : makeFakeDocumentMethods({
          kbs,
          calls,
          secretLeak,
          ensureKb,
          nextDocumentId: () => `doc-${nextDocument++}`
        }))
  }

  const provider: MemoryProvider = {
    descriptor: {
      id: providerId,
      pluginId: `fake.${providerId}`,
      name: `Fake Knowledge ${providerId}`,
      version: '1.0.0',
      summary: 'Generic fake shared-knowledge provider for host tests',
      capabilities: {
        autoInject: false,
        autoRetain: false,
        sharedKnowledgeBase: options.sharedKnowledgeBase ?? true,
        ...(options.sharedKnowledgeDocs !== undefined
          ? { sharedKnowledgeDocs: options.sharedKnowledgeDocs }
          : {}),
        autoProvisionBotKey: false
      },
      adminConfigSchema: [
        { key: 'endpoint', label: 'Endpoint', type: 'url', required: true },
        { key: 'root_key', label: 'Root Key', type: 'string', secret: true, required: true }
      ],
      botConfigSchema: [
        ...(options.uniquePerBotFieldKey
          ? [
              {
                key: options.uniquePerBotFieldKey,
                label: 'Bank',
                type: 'string' as const,
                uniquePerBot: true
              }
            ]
          : []),
        { key: 'bot_key', label: 'Bot Key', type: 'string', secret: true }
      ]
    },
    getStatus: async () => ({ ok: true, state: 'connected', message: 'healthy' }),
    describeScopes: async (ctx) => [
      {
        id: 'bot-private',
        label: 'Bot Private',
        permission: ctx.permissions.botPrivate,
        location: `banks/${ctx.botId}`,
        description: 'Per-bot bank'
      }
    ],
    recall: async (input) => {
      const kb = [...kbs.values()].find(
        (candidate) =>
          candidate.projectKey === input.ctx.projectKey && candidate.linked.has(input.ctx.botId)
      )
      if (!kb) {
        return { items: [] }
      }
      return {
        items: [...kb.documents.values()].map((document) => ({
          id: document.documentId,
          content: document.content
        }))
      }
    },
    write: async () => ({ ok: true }),
    forget: async () => ({ ok: true, removedCount: 0 }),
    getSessionMcpConfig: async () => ({
      transport: 'http',
      url: 'http://127.0.0.1:9/mcp',
      headers: {}
    }),
    ...(options.includeSharedKnowledge === false ? {} : { sharedKnowledge })
  }

  return { provider, kbs, calls, secretLeak }
}
