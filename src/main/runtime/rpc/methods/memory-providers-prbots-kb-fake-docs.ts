import type { SharedKnowledgeCreateDocumentInput } from '../../../../shared/memory-providers/memory-provider-interface'
import type { FakeKb } from './memory-providers-prbots-kb-fixtures'
import type { SharedKnowledgeDocument } from '../../../../shared/memory-providers/memory-provider-schemas'

const authFields = (input: {
  adminSecrets?: Record<string, string>
  botSecrets?: Record<string, string>
}): Record<string, Record<string, string>> => ({
  ...(input.adminSecrets ? { adminSecrets: input.adminSecrets } : {}),
  ...(input.botSecrets ? { botSecrets: input.botSecrets } : {})
})

export type FakeDocDeps = {
  kbs: Map<string, FakeKb>
  calls: { method: string; projectKey?: string; botId?: string }[]
  secretLeak: { value: string | null }
  ensureKb: (projectKey: string, kbId?: string) => FakeKb
  nextDocumentId: () => string
}

export function makeFakeDocumentMethods(deps: FakeDocDeps): Record<string, unknown> {
  const { kbs, calls, secretLeak, ensureKb, nextDocumentId } = deps
  return {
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
        documentId: nextDocumentId(),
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
    deleteDocument: async (input: { projectKey: string; kbId?: string; documentId: string }) => {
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
  }
}
