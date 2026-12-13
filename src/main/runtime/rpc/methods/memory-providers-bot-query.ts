import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  MemoryProvidersDescribeBotScopesParams,
  MemoryProvidersListFieldOptionsParams,
  MemoryProvidersTestRecallParams
} from '../../../../shared/rpc-contract/memory-providers-params'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import { requireProviderEntry } from './memory-providers-admin'

export function resolveBotAndProviderId(
  context: RpcContext,
  botId: string,
  explicitProviderId?: string
): { bot: ReturnType<RpcContext['runtime']['bots']['list']>[number]; providerId: string } {
  const bot = context.runtime.bots.list().find((candidate) => candidate.id === botId)
  if (!bot) {
    throw new InvalidArgumentError(`Bot "${botId}" not found`)
  }
  const providerId = explicitProviderId ?? bot.externalMemory?.providerId ?? ''
  if (!providerId) {
    throw new InvalidArgumentError(`Bot "${botId}" has no external memory provider selected`)
  }
  return { bot, providerId }
}

export const MEMORY_PROVIDER_BOT_QUERY_METHODS = [
  defineMethod({
    name: 'memoryProviders.describeBotScopes',
    ...notShared('workspace'),
    params: MemoryProvidersDescribeBotScopesParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const { bot, providerId } = resolveBotAndProviderId(context, params.botId, params.providerId)
      const entry = requireProviderEntry(service, providerId)
      const { ctx } = await service.resolveBotScope({
        botId: bot.id,
        projectKey: params.projectKey,
        workspaceId: params.workspaceId,
        sessionRole: params.sessionRole
      })
      const auth = await service.registry.resolveAuthFor(providerId, bot.id)
      const scopes = await withTimeout(
        entry.provider.describeScopes(ctx, {
          ...auth,
          botConfig: bot.externalMemory?.botConfig ?? {}
        }),
        entry.recallTimeoutMs,
        []
      )
      return { providerId, ctx, scopes }
    }
  }),
  defineMethod({
    name: 'memoryProviders.listFieldOptions',
    ...notShared('workspace'),
    params: MemoryProvidersListFieldOptionsParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const entry = requireProviderEntry(service, params.providerId)
      if (!entry.provider.listFieldOptions) {
        return { options: [] }
      }
      const auth = await service.registry.resolveAuthFor(params.providerId, params.botId)
      const options = await withTimeout(
        entry.provider
          .listFieldOptions({
            fieldKey: params.fieldKey,
            adminConfig: auth.adminConfig,
            adminSecrets: auth.adminSecrets,
            botId: params.botId
          })
          .catch(() => []),
        Math.min(entry.recallTimeoutMs, 3_500),
        []
      )
      return { options }
    }
  }),
  defineMethod({
    name: 'memoryProviders.testRecall',
    ...notShared('workspace'),
    params: MemoryProvidersTestRecallParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const { bot, providerId } = resolveBotAndProviderId(context, params.botId, params.providerId)
      const entry = requireProviderEntry(service, providerId)
      const { ctx } = await service.resolveBotScope({
        botId: bot.id,
        projectKey: params.projectKey,
        workspaceId: params.workspaceId
      })
      const auth = await service.registry.resolveAuthFor(providerId, bot.id)
      const startedAt = Date.now()
      const result = await withTimeout(
        entry.provider.recall({
          ctx,
          query: params.query,
          mode: params.mode ?? bot.externalMemory?.autoInjectMode ?? 'auto',
          maxItems: params.limit,
          auth: { ...auth, botConfig: bot.externalMemory?.botConfig ?? {} }
        }),
        entry.recallTimeoutMs,
        { items: [], formattedContext: undefined }
      )
      return {
        providerId,
        ctx,
        tookMs: Date.now() - startedAt,
        items: result.items,
        formattedContext: result.formattedContext
      }
    }
  })
] as const
