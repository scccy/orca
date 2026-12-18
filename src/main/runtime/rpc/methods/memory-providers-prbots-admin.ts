import {
  MemoryProvidersCreateProjectKbParams,
  MemoryProvidersGetProjectDocumentParams,
  MemoryProvidersGrantPrBotProjectParams,
  MemoryProvidersListPrBotsParams,
  MemoryProvidersListProjectDocumentsParams,
  MemoryProvidersRevokePrBotProjectParams
} from '../../../../shared/rpc-contract/memory-providers-params'
import { MemoryProviderPrBotConflictError } from '../../../memory-providers/memory-provider-config-store'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { ownerOnly } from './bots-caller-gates'
import {
  assertDocumentProject,
  filterProjectDocuments
} from './memory-providers-prbots-document-guards'
import {
  authFields,
  callProvider,
  DEGRADED_DOCS_UNSUPPORTED,
  DEGRADED_PROVIDER_DISABLED,
  DEGRADED_SHARED_KNOWLEDGE_UNSUPPORTED,
  ensureProjectKb,
  resolveSharedKnowledge,
  supportsDocuments
} from './memory-providers-prbots-support'
import { toPrBotProject } from './memory-providers-prbots-bot-links'
import { revalidateKnowledgeTarget } from './memory-providers-prbots-revalidation'

export const MEMORY_PROVIDER_PR_BOT_ADMIN_METHODS = [
  defineMethod({
    name: 'memoryProviders.listPrBots',
    ...notShared('host-admin'),
    params: MemoryProvidersListPrBotsParams,
    handler: async (_params, context) => {
      ownerOnly(context, 'Only the host owner can manage PRBot project authorizations')
      const service = context.runtime.memoryProviders
      const bots = new Map(context.runtime.bots.list().map((bot) => [bot.id, bot]))
      const authorizations = await service.configStore.listPrBotAuthorizations()
      return {
        projects: authorizations.map((authorization) =>
          toPrBotProject(authorization, bots.get(authorization.botId))
        )
      }
    }
  }),
  defineMethod({
    name: 'memoryProviders.grantPrBotProject',
    ...notShared('host-admin'),
    params: MemoryProvidersGrantPrBotProjectParams,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can manage PRBot project authorizations')
      const service = context.runtime.memoryProviders
      const bot = context.runtime.bots.list().find((candidate) => candidate.id === params.botId)
      if (!bot) {
        throw new InvalidArgumentError(`Bot "${params.botId}" not found`)
      }
      try {
        const result = await service.configStore.grantPrBotProject(params.botId, params.projectKey)
        return {
          created: result.created,
          project: toPrBotProject(result.authorization, bot)
        }
      } catch (error) {
        if (error instanceof MemoryProviderPrBotConflictError) {
          throw new InvalidArgumentError(error.message)
        }
        throw error
      }
    }
  }),
  defineMethod({
    name: 'memoryProviders.revokePrBotProject',
    ...notShared('host-admin'),
    params: MemoryProvidersRevokePrBotProjectParams,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can manage PRBot project authorizations')
      const service = context.runtime.memoryProviders
      try {
        const result = await service.configStore.revokePrBotProject(params.botId, params.projectKey)
        return {
          revoked: result.revoked,
          projectKey: result.projectKey
        }
      } catch (error) {
        if (error instanceof MemoryProviderPrBotConflictError) {
          throw new InvalidArgumentError(error.message)
        }
        throw error
      }
    }
  })
] as const

export const MEMORY_PROVIDER_PR_BOT_READ_METHODS = [
  defineMethod({
    name: 'memoryProviders.listProjectDocuments',
    ...notShared('workspace'),
    params: MemoryProvidersListProjectDocumentsParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const target = await resolveSharedKnowledge(context, service, params)
      if (!target.enabled) {
        return { supported: false, documents: [], degradedReason: DEGRADED_PROVIDER_DISABLED }
      }
      if (!supportsDocuments(target.api)) {
        return { supported: false, documents: [], degradedReason: DEGRADED_DOCS_UNSUPPORTED }
      }
      let checked = await revalidateKnowledgeTarget(context, service, params, target)
      const documents = await callProvider('listDocuments', checked.timeoutMs, checked.auth, () =>
        checked.api!.listDocuments!({
          projectKey: checked.access.projectKey,
          ...(params.kbId ? { kbId: params.kbId } : {}),
          ...(params.query ? { query: params.query } : {}),
          ...authFields(checked.auth, checked.access.bot)
        })
      )
      checked = await revalidateKnowledgeTarget(context, service, params, checked)
      return {
        supported: true,
        documents: filterProjectDocuments(documents, checked.access.projectKey, params.kbId)
      }
    }
  }),
  defineMethod({
    name: 'memoryProviders.createProjectKb',
    ...notShared('workspace'),
    params: MemoryProvidersCreateProjectKbParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const target = await resolveSharedKnowledge(context, service, params)
      const base = {
        providerId: target.providerId,
        projectKey: target.access.projectKey
      }
      if (!target.enabled) {
        return {
          ...base,
          supported: false,
          kbId: null,
          created: false,
          degradedReason: DEGRADED_PROVIDER_DISABLED
        }
      }
      if (!target.api?.ensureProjectKB) {
        return {
          ...base,
          supported: false,
          kbId: null,
          created: false,
          degradedReason: DEGRADED_SHARED_KNOWLEDGE_UNSUPPORTED
        }
      }
      let checked = await revalidateKnowledgeTarget(context, service, params, target)
      const ensured = await ensureProjectKb(checked, params.projectName)
      checked = await revalidateKnowledgeTarget(context, service, params, checked)
      return { ...base, supported: true, kbId: ensured.kbId, created: ensured.created }
    }
  }),
  defineMethod({
    name: 'memoryProviders.getProjectDocument',
    ...notShared('workspace'),
    params: MemoryProvidersGetProjectDocumentParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const target = await resolveSharedKnowledge(context, service, params)
      if (!target.enabled) {
        return { supported: false, document: null, degradedReason: DEGRADED_PROVIDER_DISABLED }
      }
      if (!supportsDocuments(target.api)) {
        return { supported: false, document: null, degradedReason: DEGRADED_DOCS_UNSUPPORTED }
      }
      let checked = await revalidateKnowledgeTarget(context, service, params, target)
      const document = await callProvider('getDocument', checked.timeoutMs, checked.auth, () =>
        checked.api!.getDocument!({
          projectKey: checked.access.projectKey,
          ...(params.kbId ? { kbId: params.kbId } : {}),
          documentId: params.documentId,
          ...authFields(checked.auth, checked.access.bot)
        })
      )
      checked = await revalidateKnowledgeTarget(context, service, params, checked)
      if (document) {
        assertDocumentProject(document, checked.access.projectKey, params.kbId, params.documentId)
      }
      return { supported: true, document }
    }
  })
] as const
