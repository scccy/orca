import type {
  MemoryProvider,
  SharedKnowledgeCreateDocumentInput
} from '../../../../shared/memory-providers/memory-provider-interface'
import type { FakeKb, KnowledgeProviderOptions } from './memory-providers-prbots-kb-fixtures'
import type {
  SharedKnowledgeDocument,
  SharedKnowledgeProjectKbInfo
} from '../../../../shared/memory-providers/memory-provider-schemas'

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

  const authFields = (input: {
    adminSecrets?: Record<string, string>
    botSecrets?: Record<string, string>
  }) => ({
    ...(input.adminSecrets ? { adminSecrets: input.adminSecrets } : {}),
    ...(input.botSecrets ? { botSecrets: input.botSecrets } : {})
  })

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
      : {
          listDocuments: async (input: {
            projectKey: string
            kbId?: string
            query?: string
            adminSecrets?: Record<string, string>
            botSecrets?: Record<string, string>
          }) => {
            calls.push({ method: 'listDocuments', projectKey: input.projectKey })
            if (secretLeak.value) {
              const credentials = authFields(input)
              throw new Error(`upstream failure ${secretLeak.value} ${JSON.stringify(credentials)}`)
            }
            const query = input.query?.toLowerCase()
            return [...kbs.values()]
              .filter(
                (kb) =>
                  kb.projectKey === input.projectKey &&
                  (input.kbId === undefined || kb.kbId === input.kbId)
              )
              .flatMap((kb) => [...kb.documents.values()])
              .filter(
                (document) =>
                  !query ||
                  document.title.toLowerCase().includes(query) ||
                  document.content.toLowerCase().includes(query)
              )
          },
          getDocument: async (input: { projectKey: string; kbId?: string; documentId: string }) => {
            calls.push({ method: 'getDocument', projectKey: input.projectKey })
            for (const kb of kbs.values()) {
              if (
                kb.projectKey === input.projectKey &&
                (input.kbId === undefined || kb.kbId === input.kbId)
              ) {
                const found = kb.documents.get(input.documentId)
                if (found) {
                  return found
                }
              }
            }
            return null
          },
          createDocument: async (input: SharedKnowledgeCreateDocumentInput) => {
            calls.push({ method: 'createDocument', projectKey: input.projectKey })
            const kb = ensureKb(input.projectKey, input.kbId)
            const document: SharedKnowledgeDocument = {
              documentId: `doc-${nextDocument++}`,
              projectKey: input.projectKey,
              kbId: kb.kbId,
              title: input.title,
              content: input.content,
              ...(input.path ? { path: input.path } : {}),
              updatedAt: '2023-11-14T22:13:20.000Z'
            }
            kb.documents.set(document.documentId, document)
            return document
          },
          updateDocument: async (input: {
            projectKey: string
            kbId?: string
            documentId: string
            title?: string
            content?: string
            path?: string
          }) => {
            calls.push({ method: 'updateDocument', projectKey: input.projectKey })
            for (const kb of kbs.values()) {
              if (
                kb.projectKey !== input.projectKey ||
                (input.kbId !== undefined && kb.kbId !== input.kbId)
              ) {
                continue
              }
              const current = kb.documents.get(input.documentId)
              if (!current) {
                continue
              }
              const updated: SharedKnowledgeDocument = {
                ...current,
                ...(input.title !== undefined ? { title: input.title } : {}),
                ...(input.content !== undefined ? { content: input.content } : {}),
                ...(input.path !== undefined ? { path: input.path } : {}),
                updatedAt: '2023-11-14T22:13:20.001Z'
              }
              kb.documents.set(updated.documentId, updated)
              return updated
            }
            return null
          },
          deleteDocument: async (input: {
            projectKey: string
            kbId?: string
            documentId: string
          }) => {
            calls.push({ method: 'deleteDocument', projectKey: input.projectKey })
            for (const kb of kbs.values()) {
              if (
                kb.projectKey === input.projectKey &&
                (input.kbId === undefined || kb.kbId === input.kbId)
              ) {
                if (kb.documents.delete(input.documentId)) {
                  return { ok: true }
                }
              }
            }
            return { ok: false }
          }
        })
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
      botConfigSchema: [{ key: 'bot_key', label: 'Bot Key', type: 'string', secret: true }]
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
