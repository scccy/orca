import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { MemoryProviderResolvedAuth } from '../../../../shared/memory-providers/memory-provider-interface'
import {
  MemoryProvidersInitializeAuthorizedBotsParams,
  MemoryProvidersListProjectKbsParams,
  MemoryProvidersProvisionBotKeyParams,
  MemoryProvidersSyncProjectKbParams,
  MemoryProvidersUpdateBotSecretsParams
} from '../../../../shared/rpc-contract/memory-providers-params'
import { botHomeFolder } from '../../../bots/bot-home'
import { advanceBotToolsEpoch } from '../../../bots/bot-tools-revision'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { ownerOnly } from './bots-caller-gates'
import { initializeAuthorizedBots } from './memory-providers-initialize-bots'
import { assertDelegatedOrOwner, requireProviderEntry } from './memory-providers-admin'
import {
  resolveKnowledgeAccess,
  resolveSharedKnowledge,
  snapshotTargetBinding,
  type SharedKnowledgeTarget
} from './memory-providers-prbots-access'
import { updateBotLinkedProjectKeys } from './memory-providers-prbots-bot-links'
import { revalidateKnowledgeTarget } from './memory-providers-prbots-revalidation'
import { assertProjectKb } from './memory-providers-prbots-support'
import { provisionBotForProvider } from './memory-providers-provisioning'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import {
  MEMORY_PROVIDER_BOT_QUERY_METHODS,
  resolveBotAndProviderId
} from './memory-providers-bot-query'

export const MEMORY_PROVIDER_BOT_METHODS = [
  ...MEMORY_PROVIDER_BOT_QUERY_METHODS,
  defineMethod({
    name: 'memoryProviders.provisionBotKey',
    ...notShared('host-admin'),
    params: MemoryProvidersProvisionBotKeyParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const callerAuth = await assertDelegatedOrOwner(context, service, 'provisionBotKey', params)
      const { bot, providerId } = resolveBotAndProviderId(context, params.botId, params.providerId)
      const entry = requireProviderEntry(service, providerId)
      const outcome = await provisionBotForProvider({
        context,
        service,
        entry,
        providerId,
        bot,
        skipIfInitialized: false,
        scope: 'single-bot',
        callerAuth
      })
      await service.revokeWorkerMemoryBot(bot.id, 'bot_provisioned')
      return {
        botId: bot.id,
        providerId,
        provisioned: true,
        configuredKeys: outcome.configuredKeys
      }
    }
  }),
  defineMethod({
    name: 'memoryProviders.initializeAuthorizedBots',
    ...notShared('host-admin'),
    params: MemoryProvidersInitializeAuthorizedBotsParams,
    handler: (params, context) => {
      const service = context.runtime.memoryProviders
      const entry = requireProviderEntry(service, params.providerId)
      return initializeAuthorizedBots(context, params, service, entry)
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
      await service.revokeWorkerMemoryBot(bot.id, 'bot_credentials_changed')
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
      const agentCaller = isAgentRpcCaller(context.caller)
      let access = agentCaller ? await resolveKnowledgeAccess(context, service, params) : undefined
      const botId = access?.bot.id ?? params.botId
      const projectKey = access?.projectKey ?? params.projectKey
      const auth = await service.registry.resolveAuthFor(params.providerId, botId)
      const targetBot = botId
        ? context.runtime.bots.list().find((candidate) => candidate.id === botId)
        : undefined
      const kbs = await withTimeout(
        entry.provider.sharedKnowledge.listLinkedKBs({
          ...(access ? {} : params.botId ? { botId: params.botId } : {}),
          ...(projectKey ? { projectKey } : {}),
          adminConfig: auth.adminConfig,
          adminSecrets: auth.adminSecrets,
          ...(targetBot?.externalMemory?.botConfig
            ? { botConfig: targetBot.externalMemory.botConfig }
            : {})
        }),
        entry.recallTimeoutMs,
        []
      )
      if (agentCaller) {
        const fresh = await resolveKnowledgeAccess(context, service, params)
        if (!access || fresh.bot.id !== access.bot.id || fresh.projectKey !== access.projectKey) {
          throw new InvalidArgumentError('PRBot authorization changed during the operation')
        }
        requireProviderEntry(service, params.providerId)
        if (!(await service.configStore.isEnabled(params.providerId))) {
          throw new InvalidArgumentError('Memory provider is no longer enabled')
        }
        access = fresh
      }
      return {
        supported: true,
        kbs: access ? kbs.filter((kb) => kb.projectKey === access.projectKey) : kbs
      }
    }
  }),
  defineMethod({
    name: 'memoryProviders.syncProjectKb',
    ...notShared('host-admin'),
    params: MemoryProvidersSyncProjectKbParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const caller = await assertDelegatedOrOwner(context, service, 'syncProjectKb', params)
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
      const prbotParams = {
        providerId: params.providerId,
        ...(params.botId ? { botId: params.botId } : {}),
        projectKey,
        ...(params.callerSessionId ? { callerSessionId: params.callerSessionId } : {}),
        ...(params.actingBotId ? { actingBotId: params.actingBotId } : {})
      }
      let prbot: SharedKnowledgeTarget | null = null
      let auth: MemoryProviderResolvedAuth
      let activeBot = botScope?.bot
      if (caller.caller === 'delegated-bot') {
        prbot = await resolveSharedKnowledge(context, service, prbotParams, {
          allowTargetBot: true
        })
        if (!prbot.enabled) {
          throw new InvalidArgumentError('Memory provider is no longer enabled')
        }
        if (!prbot.api) {
          throw new InvalidArgumentError(
            `Memory provider "${params.providerId}" does not support shared knowledge bases`
          )
        }
        prbot = await revalidateKnowledgeTarget(context, service, prbotParams, prbot, {
          allowTargetBot: true
        })
        auth = prbot.auth
        activeBot = prbot.access.targetBot ?? prbot.access.bot
      } else {
        auth = await service.registry.resolveAuthFor(params.providerId, params.botId)
      }
      const revalidate = async (): Promise<void> => {
        if (!prbot) {
          return
        }
        prbot = await revalidateKnowledgeTarget(context, service, prbotParams, prbot, {
          allowTargetBot: true
        })
        auth = prbot.auth
        activeBot = prbot.access.targetBot ?? prbot.access.bot
      }
      const verifyKb = async (kbId: string): Promise<void> => {
        if (prbot) {
          await revalidate()
        }
        await assertProjectKb(
          {
            access: { projectKey, ...(activeBot ? { bot: activeBot } : {}) },
            api: skb,
            auth,
            timeoutMs: entry.recallTimeoutMs
          },
          kbId
        )
        if (prbot) {
          await revalidate()
        }
      }
      if (prbot) {
        await revalidate()
      }
      const ensured = await skb.ensureProjectKB({
        projectKey,
        projectName: params.projectName ?? botScope?.ctx.projectName,
        repoRoot,
        adminConfig: auth.adminConfig,
        adminSecrets: auth.adminSecrets
      })
      if (!ensured.kbId) {
        throw new InvalidArgumentError('Memory provider did not return a project knowledge base id')
      }
      await verifyKb(ensured.kbId)
      let ingested: { ingestedCount: number } = { ingestedCount: 0 }
      if (repoRoot !== undefined) {
        await verifyKb(ensured.kbId)
        ingested = await skb.ingestProjectDocs({
          projectKey,
          kbId: ensured.kbId,
          repoRoot,
          adminConfig: auth.adminConfig,
          adminSecrets: auth.adminSecrets
        })
      }

      let linked = false
      if (params.linkBot && botScope && activeBot) {
        await verifyKb(ensured.kbId)
        const expectedBinding =
          prbot?.targetBinding ?? (await snapshotTargetBinding(service, activeBot, projectKey))
        const res = await skb.linkBotToProjectKB({
          botId: activeBot.id,
          projectKey,
          kbId: ensured.kbId,
          adminConfig: auth.adminConfig,
          adminSecrets: auth.adminSecrets,
          ...(activeBot.externalMemory?.botConfig
            ? { botConfig: activeBot.externalMemory.botConfig }
            : {})
        })
        linked = res.ok
        if (linked) {
          if (prbot) {
            await revalidate()
          }
          await updateBotLinkedProjectKeys(
            context,
            activeBot,
            params.providerId,
            projectKey,
            true,
            expectedBinding
          )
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
  })
] as const
