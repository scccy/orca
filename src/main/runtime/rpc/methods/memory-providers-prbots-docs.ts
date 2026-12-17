import {
  MemoryProvidersBindProjectKbParams,
  MemoryProvidersCreateProjectDocumentParams,
  MemoryProvidersDeleteProjectDocumentParams,
  MemoryProvidersDeleteProjectKbParams,
  MemoryProvidersUnbindProjectKbParams,
  MemoryProvidersUpdateProjectDocumentParams
} from '../../../../shared/rpc-contract/memory-providers-params'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { assertDocumentProject } from './memory-providers-prbots-document-guards'
import {
  assertProjectKb,
  authFields,
  callProvider,
  DEGRADED_DOCS_UNSUPPORTED,
  DEGRADED_KB_DELETE_UNSUPPORTED,
  DEGRADED_PROVIDER_DISABLED,
  DEGRADED_SHARED_KNOWLEDGE_UNSUPPORTED,
  ensureProjectKb,
  requireProjectDocument,
  resolveSharedKnowledge,
  supportsDocuments
} from './memory-providers-prbots-support'
import { updateBotLinkedProjectKeys } from './memory-providers-prbots-bot-links'

export const MEMORY_PROVIDER_PR_BOT_DOCUMENT_METHODS = [
  defineMethod({
    name: 'memoryProviders.createProjectDocument',
    ...notShared('workspace'),
    params: MemoryProvidersCreateProjectDocumentParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const target = await resolveSharedKnowledge(context, service, params)
      if (!target.enabled) {
        return { supported: false, document: null, degradedReason: DEGRADED_PROVIDER_DISABLED }
      }
      if (!supportsDocuments(target.api)) {
        return { supported: false, document: null, degradedReason: DEGRADED_DOCS_UNSUPPORTED }
      }
      if (params.kbId) {
        await assertProjectKb(target, params.kbId)
      }
      const kbId = params.kbId ?? (await ensureProjectKb(target)).kbId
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
      const target = await resolveSharedKnowledge(context, service, params)
      if (!target.enabled) {
        return { supported: false, document: null, degradedReason: DEGRADED_PROVIDER_DISABLED }
      }
      if (!supportsDocuments(target.api)) {
        return { supported: false, document: null, degradedReason: DEGRADED_DOCS_UNSUPPORTED }
      }
      const existing = await requireProjectDocument(target, params)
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
      if (document) {
        assertDocumentProject(document, target.access.projectKey, existing.kbId)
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
      const target = await resolveSharedKnowledge(context, service, params)
      if (!target.enabled) {
        return { supported: false, deleted: false, degradedReason: DEGRADED_PROVIDER_DISABLED }
      }
      if (!supportsDocuments(target.api)) {
        return { supported: false, deleted: false, degradedReason: DEGRADED_DOCS_UNSUPPORTED }
      }
      const existing = await requireProjectDocument(target, params)
      const result = await callProvider('deleteDocument', target.timeoutMs, target.auth, () =>
        target.api!.deleteDocument!({
          projectKey: target.access.projectKey,
          kbId: existing.kbId,
          documentId: params.documentId,
          ...authFields(target.auth, target.access.bot)
        })
      )
      return { supported: true, deleted: result.ok }
    }
  }),
  defineMethod({
    name: 'memoryProviders.deleteProjectKb',
    ...notShared('workspace'),
    params: MemoryProvidersDeleteProjectKbParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const target = await resolveSharedKnowledge(context, service, params)
      if (!target.enabled) {
        return { supported: false, deleted: false, degradedReason: DEGRADED_PROVIDER_DISABLED }
      }
      if (!target.api?.deleteProjectKB) {
        return {
          supported: false,
          deleted: false,
          degradedReason: DEGRADED_KB_DELETE_UNSUPPORTED
        }
      }
      await assertProjectKb(target, params.kbId)
      const result = await callProvider('deleteProjectKB', target.timeoutMs, target.auth, () =>
        target.api!.deleteProjectKB!({
          projectKey: target.access.projectKey,
          ...(params.kbId ? { kbId: params.kbId } : {}),
          ...authFields(target.auth, target.access.bot)
        })
      )
      return { supported: true, deleted: result.ok }
    }
  }),
  defineMethod({
    name: 'memoryProviders.bindProjectKb',
    ...notShared('workspace'),
    params: MemoryProvidersBindProjectKbParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const target = await resolveSharedKnowledge(context, service, params, {
        allowTargetBot: true
      })
      const bot = target.access.targetBot ?? target.access.bot
      if (!target.enabled) {
        return {
          supported: false,
          bound: false,
          providerId: target.providerId,
          projectKey: target.access.projectKey,
          botId: bot.id,
          degradedReason: DEGRADED_PROVIDER_DISABLED
        }
      }
      if (!target.api?.linkBotToProjectKB) {
        return {
          supported: false,
          bound: false,
          providerId: target.providerId,
          projectKey: target.access.projectKey,
          botId: bot.id,
          degradedReason: DEGRADED_SHARED_KNOWLEDGE_UNSUPPORTED
        }
      }
      await assertProjectKb(target, params.kbId)
      const result = await callProvider('linkBotToProjectKB', target.timeoutMs, target.auth, () =>
        target.api!.linkBotToProjectKB!({
          botId: bot.id,
          projectKey: target.access.projectKey,
          ...(params.kbId ? { kbId: params.kbId } : {}),
          permission: params.permission ?? 'ro',
          ...authFields(target.auth, bot)
        })
      )
      if (result.ok) {
        await updateBotLinkedProjectKeys(
          context,
          bot,
          target.providerId,
          target.access.projectKey,
          true
        )
      }
      return {
        supported: true,
        bound: result.ok,
        providerId: target.providerId,
        projectKey: target.access.projectKey,
        botId: bot.id
      }
    }
  }),
  defineMethod({
    name: 'memoryProviders.unbindProjectKb',
    ...notShared('workspace'),
    params: MemoryProvidersUnbindProjectKbParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const target = await resolveSharedKnowledge(context, service, params, {
        allowTargetBot: true
      })
      const bot = target.access.targetBot ?? target.access.bot
      if (!target.enabled) {
        return {
          supported: false,
          unlinked: false,
          providerId: target.providerId,
          projectKey: target.access.projectKey,
          botId: bot.id,
          degradedReason: DEGRADED_PROVIDER_DISABLED
        }
      }
      if (!target.api?.unlinkBotFromProjectKB) {
        return {
          supported: false,
          unlinked: false,
          providerId: target.providerId,
          projectKey: target.access.projectKey,
          botId: bot.id,
          degradedReason: DEGRADED_SHARED_KNOWLEDGE_UNSUPPORTED
        }
      }
      await assertProjectKb(target, params.kbId)
      const result = await callProvider(
        'unlinkBotFromProjectKB',
        target.timeoutMs,
        target.auth,
        () =>
          target.api!.unlinkBotFromProjectKB!({
            botId: bot.id,
            projectKey: target.access.projectKey,
            ...(params.kbId ? { kbId: params.kbId } : {}),
            ...authFields(target.auth, bot)
          })
      )
      if (result.ok) {
        await updateBotLinkedProjectKeys(
          context,
          bot,
          target.providerId,
          target.access.projectKey,
          false
        )
      }
      return {
        supported: true,
        unlinked: result.ok,
        providerId: target.providerId,
        projectKey: target.access.projectKey,
        botId: bot.id
      }
    }
  })
] as const
