import { stripSecretConfigFields } from '../../../../shared/memory-providers/memory-provider-schemas'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  MemoryProvidersDescribeBotScopesParams,
  MemoryProvidersListProjectKbsParams,
  MemoryProvidersProvisionBotKeyParams,
  MemoryProvidersSyncProjectKbParams,
  MemoryProvidersTestRecallParams,
  MemoryProvidersUpdateBotSecretsParams
} from '../../../../shared/rpc-contract/memory-providers-params'
import { botHomeFolder } from '../../../bots/bot-home'
import { advanceBotToolsEpoch } from '../../../bots/bot-tools-revision'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import { ownerOnly } from './bots-caller-gates'
import { assertDelegatedOrOwner, requireProviderEntry } from './memory-providers-admin'

function resolveBotAndProviderId(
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

export const MEMORY_PROVIDER_BOT_METHODS = [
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
      const scopes = await withTimeout(
        entry.provider.describeScopes(ctx),
        entry.recallTimeoutMs,
        []
      )
      return { providerId, ctx, scopes }
    }
  }),
  defineMethod({
    name: 'memoryProviders.provisionBotKey',
    ...notShared('host-admin'),
    params: MemoryProvidersProvisionBotKeyParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      await assertDelegatedOrOwner(context, service, 'provisionBotKey', params)
      const { bot, providerId } = resolveBotAndProviderId(context, params.botId, params.providerId)
      const entry = requireProviderEntry(service, providerId)
      if (
        !entry.provider.descriptor.capabilities.autoProvisionBotKey ||
        !entry.provider.provisionBotKey
      ) {
        throw new InvalidArgumentError(
          `Memory provider "${providerId}" does not support automatic bot key provisioning`
        )
      }
      const auth = await service.registry.resolveAuthFor(providerId, bot.id)
      const provisioned = await withTimeout(
        entry.provider.provisionBotKey({
          botId: bot.id,
          botName: bot.name,
          adminConfig: auth.adminConfig,
          adminSecrets: auth.adminSecrets,
          existingBotConfig: bot.externalMemory?.botConfig
        }),
        Math.max(entry.retainTimeoutMs, 10_000),
        null
      )
      if (!provisioned) {
        throw new Error(`Timed out provisioning bot key for "${bot.id}" on "${providerId}"`)
      }
      await service.credentialStore.setBotSecrets(bot.id, providerId, provisioned.botSecrets)
      if (provisioned.botConfig) {
        const safeConfig = stripSecretConfigFields(
          provisioned.botConfig,
          entry.provider.descriptor.botConfigSchema
        )
        await context.runtime.bots.update(bot.id, (current) => ({
          externalMemory: {
            on: current.externalMemory?.on ?? false,
            providerId,
            ...(current.externalMemory?.autoInjectMode
              ? { autoInjectMode: current.externalMemory.autoInjectMode }
              : {}),
            ...(current.externalMemory?.linkedProjectKeys
              ? { linkedProjectKeys: current.externalMemory.linkedProjectKeys }
              : {}),
            botConfig: {
              ...current.externalMemory?.botConfig,
              ...safeConfig
            }
          }
        }))
      }
      advanceBotToolsEpoch(botHomeFolder(bot))
      return {
        botId: bot.id,
        providerId,
        provisioned: true,
        configuredKeys: Object.keys(provisioned.botSecrets)
      }
    }
  }),
  defineMethod({
    name: 'memoryProviders.updateBotSecrets',
    ...notShared('host-admin'),
    params: MemoryProvidersUpdateBotSecretsParams,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can set per-bot memory provider secrets')
      const service = context.runtime.memoryProviders
      const { bot, providerId } = resolveBotAndProviderId(context, params.botId, params.providerId)
      const entry = requireProviderEntry(service, providerId)
      await service.credentialStore.setBotSecrets(bot.id, providerId, params.secrets)
      advanceBotToolsEpoch(botHomeFolder(bot))
      const secretKeys = entry.provider.descriptor.botConfigSchema
        .filter((field) => field.secret)
        .map((field) => field.key)
      const botSecretConfigured = await service.credentialStore.getBotSecretConfigured(
        bot.id,
        providerId,
        secretKeys
      )
      return { botId: bot.id, providerId, botSecretConfigured }
    }
  }),
  defineMethod({
    name: 'memoryProviders.listProjectKbs',
    ...notShared('workspace'),
    params: MemoryProvidersListProjectKbsParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const entry = requireProviderEntry(service, params.providerId)
      if (
        !entry.provider.descriptor.capabilities.sharedKnowledgeBase ||
        !entry.provider.sharedKnowledge?.listLinkedKBs
      ) {
        return { supported: false, kbs: [] }
      }
      const auth = await service.registry.resolveAuthFor(params.providerId, params.botId)
      const kbs = await withTimeout(
        entry.provider.sharedKnowledge.listLinkedKBs({
          botId: params.botId,
          projectKey: params.projectKey,
          adminConfig: auth.adminConfig,
          adminSecrets: auth.adminSecrets
        }),
        entry.recallTimeoutMs,
        []
      )
      return { supported: true, kbs }
    }
  }),
  defineMethod({
    name: 'memoryProviders.syncProjectKb',
    ...notShared('host-admin'),
    params: MemoryProvidersSyncProjectKbParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      await assertDelegatedOrOwner(context, service, 'syncProjectKb', params)
      const entry = requireProviderEntry(service, params.providerId)
      const skb = entry.provider.sharedKnowledge
      if (!entry.provider.descriptor.capabilities.sharedKnowledgeBase || !skb) {
        throw new InvalidArgumentError(
          `Memory provider "${params.providerId}" does not support shared knowledge bases`
        )
      }
      const botScope = params.botId
        ? await service.resolveBotScope({ botId: params.botId, projectKey: params.projectKey })
        : null
      const dirInfo = params.directory
        ? await service.scopeResolver.resolveProjectKeyForDirectory(
            params.directory,
            params.projectKey
          )
        : null
      const projectKey = params.projectKey ?? dirInfo?.projectKey ?? botScope?.ctx.projectKey
      const repoRoot = dirInfo?.repoRoot ?? params.directory ?? botScope?.ctx.repoRoot
      if (!projectKey) {
        throw new InvalidArgumentError('projectKey or directory is required to sync project KB')
      }
      const auth = await service.registry.resolveAuthFor(params.providerId, params.botId)
      const ensured = await skb.ensureProjectKB({
        projectKey,
        projectName: params.projectName ?? botScope?.ctx.projectName,
        repoRoot,
        adminConfig: auth.adminConfig,
        adminSecrets: auth.adminSecrets
      })
      const ingested =
        repoRoot !== undefined
          ? await skb.ingestProjectDocs({
              projectKey,
              kbId: ensured.kbId,
              repoRoot,
              adminConfig: auth.adminConfig,
              adminSecrets: auth.adminSecrets
            })
          : { ingestedCount: 0 }

      let linked = false
      if (params.linkBot && botScope) {
        const res = await skb.linkBotToProjectKB({
          botId: botScope.bot.id,
          projectKey,
          kbId: ensured.kbId,
          adminConfig: auth.adminConfig,
          adminSecrets: auth.adminSecrets
        })
        linked = res.ok
        if (linked) {
          const currentKeys = botScope.bot.externalMemory?.linkedProjectKeys ?? []
          if (!currentKeys.includes(projectKey)) {
            await context.runtime.bots.update(botScope.bot.id, (current) => ({
              externalMemory: {
                on: current.externalMemory?.on ?? false,
                providerId: current.externalMemory?.providerId ?? params.providerId,
                ...(current.externalMemory?.autoInjectMode
                  ? { autoInjectMode: current.externalMemory.autoInjectMode }
                  : {}),
                ...(current.externalMemory?.botConfig
                  ? { botConfig: current.externalMemory.botConfig }
                  : {}),
                linkedProjectKeys: [
                  ...(current.externalMemory?.linkedProjectKeys ?? []),
                  projectKey
                ]
              }
            }))
          }
        }
      }
      return {
        providerId: params.providerId,
        projectKey,
        created: ensured.created,
        kbId: ensured.kbId,
        ingestedCount: ingested.ingestedCount,
        linked
      }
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
