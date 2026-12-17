import type {
  MemoryProviderWorkerMethod,
  SharedKnowledgeApi,
  SharedKnowledgeCreateDocumentInput,
  SharedKnowledgeDeleteDocumentInput,
  SharedKnowledgeDeleteProjectKBInput,
  SharedKnowledgeGetDocumentInput,
  SharedKnowledgeListDocumentsInput,
  SharedKnowledgeUpdateDocumentInput
} from '../../shared/memory-providers/memory-provider-interface'

type PluginInvoke = <T>(
  method: MemoryProviderWorkerMethod,
  payload: unknown,
  timeoutMs: number
) => Promise<T>

export function createPluginSharedKnowledge(
  invoke: PluginInvoke,
  recallTimeoutMs: number,
  retainTimeoutMs: number,
  includeDocs: boolean
): SharedKnowledgeApi {
  const base: SharedKnowledgeApi = {
    ensureProjectKB: (input) => invoke('sharedKnowledge.ensureProjectKB', input, retainTimeoutMs),
    ingestProjectDocs: (input) =>
      invoke('sharedKnowledge.ingestProjectDocs', input, Math.max(retainTimeoutMs, 30_000)),
    linkBotToProjectKB: (input) =>
      invoke('sharedKnowledge.linkBotToProjectKB', input, retainTimeoutMs),
    unlinkBotFromProjectKB: (input) =>
      invoke('sharedKnowledge.unlinkBotFromProjectKB', input, retainTimeoutMs),
    listLinkedKBs: (input) => invoke('sharedKnowledge.listLinkedKBs', input, recallTimeoutMs)
  }
  if (!includeDocs) {
    return base
  }
  return {
    ...base,
    deleteProjectKB: (input: SharedKnowledgeDeleteProjectKBInput) =>
      invoke('sharedKnowledge.deleteProjectKB', input, retainTimeoutMs),
    listDocuments: (input: SharedKnowledgeListDocumentsInput) =>
      invoke('sharedKnowledge.listDocuments', input, recallTimeoutMs),
    getDocument: (input: SharedKnowledgeGetDocumentInput) =>
      invoke('sharedKnowledge.getDocument', input, recallTimeoutMs),
    createDocument: (input: SharedKnowledgeCreateDocumentInput) =>
      invoke('sharedKnowledge.createDocument', input, retainTimeoutMs),
    updateDocument: (input: SharedKnowledgeUpdateDocumentInput) =>
      invoke('sharedKnowledge.updateDocument', input, retainTimeoutMs),
    deleteDocument: (input: SharedKnowledgeDeleteDocumentInput) =>
      invoke('sharedKnowledge.deleteDocument', input, retainTimeoutMs)
  }
}
