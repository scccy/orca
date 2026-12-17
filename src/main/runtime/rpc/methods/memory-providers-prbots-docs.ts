import {
  MemoryProvidersCreateProjectDocumentParams,
  MemoryProvidersDeleteProjectDocumentParams,
  MemoryProvidersUpdateProjectDocumentParams
} from '../../../../shared/rpc-contract/memory-providers-params'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { assertDocumentProject } from './memory-providers-prbots-document-guards'
import {
  revalidateKnowledgeTarget,
  revalidateProjectKbTarget
} from './memory-providers-prbots-revalidation'
import {
  authFields,
  callProvider,
  DEGRADED_DOCS_UNSUPPORTED,
  DEGRADED_PROVIDER_DISABLED,
  ensureProjectKb,
  requireProjectDocument,
  resolveSharedKnowledge,
  supportsDocuments
} from './memory-providers-prbots-support'

export const MEMORY_PROVIDER_PR_BOT_DOCUMENT_METHODS = [
  defineMethod({
    name: 'memoryProviders.createProjectDocument',
    ...notShared('workspace'),
    params: MemoryProvidersCreateProjectDocumentParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      let target = await resolveSharedKnowledge(context, service, params)
      if (!target.enabled) {
        return { supported: false, document: null, degradedReason: DEGRADED_PROVIDER_DISABLED }
      }
      if (!supportsDocuments(target.api)) {
        return { supported: false, document: null, degradedReason: DEGRADED_DOCS_UNSUPPORTED }
      }
      let kbId = params.kbId
      if (kbId) {
        target = await revalidateProjectKbTarget(context, service, params, target, kbId)
      } else {
        target = await revalidateKnowledgeTarget(context, service, params, target)
        kbId = (await ensureProjectKb(target)).kbId
        target = await revalidateKnowledgeTarget(context, service, params, target)
      }
      target = await revalidateKnowledgeTarget(context, service, params, target)
      const document = await callProvider('createDocument', target.timeoutMs, target.auth, () =>
        target.api!.createDocument!({
          projectKey: target.access.projectKey,
          ...(kbId ? { kbId } : {}),
          title: params.title,
          content: params.content,
          ...(params.path ? { path: params.path } : {}),
          ...authFields(target.auth, target.access.bot)
        })
      )
      target = await revalidateKnowledgeTarget(context, service, params, target)
      assertDocumentProject(document, target.access.projectKey, kbId)
      return { supported: true, document }
    }
  }),
  defineMethod({
    name: 'memoryProviders.updateProjectDocument',
    ...notShared('workspace'),
    params: MemoryProvidersUpdateProjectDocumentParams,
    handler: async (params, context) => {
      if (params.title === undefined && params.content === undefined && params.path === undefined) {
        throw new InvalidArgumentError('title, content, or path is required')
      }
      const service = context.runtime.memoryProviders
      let target = await resolveSharedKnowledge(context, service, params)
      if (!target.enabled) {
        return { supported: false, document: null, degradedReason: DEGRADED_PROVIDER_DISABLED }
      }
      if (!supportsDocuments(target.api)) {
        return { supported: false, document: null, degradedReason: DEGRADED_DOCS_UNSUPPORTED }
      }
      const existing = await requireProjectDocument(target, params)
      target = await revalidateKnowledgeTarget(context, service, params, target)
      const document = await callProvider('updateDocument', target.timeoutMs, target.auth, () =>
        target.api!.updateDocument!({
          projectKey: target.access.projectKey,
          kbId: existing.kbId,
          documentId: params.documentId,
          ...(params.title !== undefined ? { title: params.title } : {}),
          ...(params.content !== undefined ? { content: params.content } : {}),
          ...(params.path !== undefined ? { path: params.path } : {}),
          ...authFields(target.auth, target.access.bot)
        })
      )
      target = await revalidateKnowledgeTarget(context, service, params, target)
      if (document) {
        assertDocumentProject(document, target.access.projectKey, existing.kbId, params.documentId)
      }
      return { supported: true, document }
    }
  }),
  defineMethod({
    name: 'memoryProviders.deleteProjectDocument',
    ...notShared('workspace'),
    params: MemoryProvidersDeleteProjectDocumentParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      let target = await resolveSharedKnowledge(context, service, params)
      if (!target.enabled) {
        return { supported: false, deleted: false, degradedReason: DEGRADED_PROVIDER_DISABLED }
      }
      if (!supportsDocuments(target.api)) {
        return { supported: false, deleted: false, degradedReason: DEGRADED_DOCS_UNSUPPORTED }
      }
      const existing = await requireProjectDocument(target, params)
      target = await revalidateKnowledgeTarget(context, service, params, target)
      const result = await callProvider('deleteDocument', target.timeoutMs, target.auth, () =>
        target.api!.deleteDocument!({
          projectKey: target.access.projectKey,
          kbId: existing.kbId,
          documentId: params.documentId,
          ...authFields(target.auth, target.access.bot)
        })
      )
      target = await revalidateKnowledgeTarget(context, service, params, target)
      return { supported: true, deleted: result.ok }
    }
  })
] as const
