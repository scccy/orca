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
      const documents = await callProvider('listDocuments', target.timeoutMs, target.auth, () =>
        target.api!.listDocuments!({
          projectKey: target.access.projectKey,
          ...(params.kbId ? { kbId: params.kbId } : {}),
          ...(params.query ? { query: params.query } : {}),
          ...authFields(target.auth, target.access.bot)
        })
      )
      return {
        supported: true,
        documents: filterProjectDocuments(documents, target.access.projectKey, params.kbId)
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
      const ensured = await ensureProjectKb(target, params.projectName)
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
      const document = await callProvider('getDocument', target.timeoutMs, target.auth, () =>
        target.api!.getDocument!({
          projectKey: target.access.projectKey,
          ...(params.kbId ? { kbId: params.kbId } : {}),
          documentId: params.documentId,
          ...authFields(target.auth, target.access.bot)
        })
      )
      if (document) {
        assertDocumentProject(document, target.access.projectKey, params.kbId)
      }
      return { supported: true, document }
    }
  })
] as const
