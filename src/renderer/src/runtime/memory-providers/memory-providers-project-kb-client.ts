import type {
  MemoryProviderBindProjectKbResult,
  MemoryProviderCreateProjectDocumentResult,
  MemoryProviderDeleteProjectDocumentResult,
  MemoryProviderDeleteProjectKbResult,
  MemoryProviderGetProjectDocumentResult,
  MemoryProviderListProjectDocumentsResult,
  MemoryProviderUnbindProjectKbResult,
  MemoryProviderUpdateProjectDocumentResult
} from '../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getRuntimeTargetHostId } from '../rpc/targets/runtime-client-target'
import { call, emitMemoryProvidersChanged } from './memory-providers-client-core'

type ProjectKnowledgeTarget = {
  providerId: string
  botId?: string
  projectKey?: string
  kbId?: string
  callerSessionId?: string
  actingBotId?: string
}

export function listMemoryProjectDocuments(
  target: RuntimeClientTarget,
  input: ProjectKnowledgeTarget & { query?: string }
): Promise<MemoryProviderListProjectDocumentsResult> {
  return call<MemoryProviderListProjectDocumentsResult>(target, 'listProjectDocuments', input)
}

export function getMemoryProjectDocument(
  target: RuntimeClientTarget,
  input: ProjectKnowledgeTarget & { documentId: string }
): Promise<MemoryProviderGetProjectDocumentResult> {
  return call<MemoryProviderGetProjectDocumentResult>(target, 'getProjectDocument', input)
}

export function createMemoryProjectDocument(
  target: RuntimeClientTarget,
  input: ProjectKnowledgeTarget & { title: string; content: string; path?: string }
): Promise<MemoryProviderCreateProjectDocumentResult> {
  return call<MemoryProviderCreateProjectDocumentResult>(target, 'createProjectDocument', input)
}

export function updateMemoryProjectDocument(
  target: RuntimeClientTarget,
  input: ProjectKnowledgeTarget & {
    documentId: string
    title?: string
    content?: string
    path?: string
  }
): Promise<MemoryProviderUpdateProjectDocumentResult> {
  return call<MemoryProviderUpdateProjectDocumentResult>(target, 'updateProjectDocument', input)
}

export function deleteMemoryProjectDocument(
  target: RuntimeClientTarget,
  input: ProjectKnowledgeTarget & { documentId: string }
): Promise<MemoryProviderDeleteProjectDocumentResult> {
  return call<MemoryProviderDeleteProjectDocumentResult>(target, 'deleteProjectDocument', input)
}

export function deleteMemoryProjectKb(
  target: RuntimeClientTarget,
  input: ProjectKnowledgeTarget
): Promise<MemoryProviderDeleteProjectKbResult> {
  return call<MemoryProviderDeleteProjectKbResult>(target, 'deleteProjectKb', input)
}

export async function bindMemoryProjectKb(
  target: RuntimeClientTarget,
  input: ProjectKnowledgeTarget & {
    botId: string
    permission?: 'ro' | 'rw'
    expectedBankId?: string
  }
): Promise<MemoryProviderBindProjectKbResult> {
  const result = await call<MemoryProviderBindProjectKbResult>(target, 'bindProjectKb', input)
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}

export async function unbindMemoryProjectKb(
  target: RuntimeClientTarget,
  input: ProjectKnowledgeTarget & { botId: string; expectedBankId?: string }
): Promise<MemoryProviderUnbindProjectKbResult> {
  const result = await call<MemoryProviderUnbindProjectKbResult>(target, 'unbindProjectKb', input)
  emitMemoryProvidersChanged(getRuntimeTargetHostId(target))
  return result
}
