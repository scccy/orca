import type { SharedKnowledgeDocument } from '../../../../shared/memory-providers/memory-provider-schemas'
import { InvalidArgumentError } from '../core'

export function filterProjectDocuments(
  documents: readonly SharedKnowledgeDocument[],
  projectKey: string,
  kbId?: string
): SharedKnowledgeDocument[] {
  return documents.filter(
    (document) =>
      document.projectKey === projectKey && (kbId === undefined || document.kbId === kbId)
  )
}

export function assertDocumentProject(
  document: SharedKnowledgeDocument,
  projectKey: string,
  kbId?: string,
  documentId?: string
): void {
  if (document.projectKey !== projectKey) {
    throw new InvalidArgumentError('Provider returned a document for another project')
  }
  if (kbId !== undefined && document.kbId !== kbId) {
    throw new InvalidArgumentError('Provider returned a document from another knowledge base')
  }
  if (documentId !== undefined && document.documentId !== documentId) {
    throw new InvalidArgumentError('Provider returned a different document than requested')
  }
}
