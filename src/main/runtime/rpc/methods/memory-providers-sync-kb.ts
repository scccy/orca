import type { MemoryProviderResolvedAuth } from '../../../../shared/memory-providers/memory-provider-interface'
import { MemoryProvidersSyncProjectKbParams } from '../../../../shared/rpc-contract/memory-providers-params'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { assertDelegatedOrOwner, requireProviderEntry } from './memory-providers-admin'
import {
  assertBotMemoryProvider,
  assertKnowledgeEndpointsProvider,
  assertSelfTargetProjectMembership,
  resolveSharedKnowledge,
  snapshotTargetBinding,
  type SharedKnowledgeTarget
} from './memory-providers-prbots-access'
import { updateBotLinkedProjectKeys } from './memory-providers-prbots-bot-links'
import { revalidateKnowledgeTarget } from './memory-providers-prbots-revalidation'
import { assertProjectKb } from './memory-providers-prbots-support'
import {
  assertSyncDirectoryOwnership,
  resolveSyncDirectoryIdentity
} from './memory-providers-sync-identity'

export const MEMORY_PROVIDER_SYNC_KB_METHODS = [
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
      const dirIdentity = params.directory
        ? await resolveSyncDirectoryIdentity(service, params.directory)
        : null
      const projectKey = params.projectKey ?? dirIdentity?.directoryKey ?? botScope?.ctx.projectKey
      const repoRoot = dirIdentity?.repoRoot ?? params.directory ?? botScope?.ctx.repoRoot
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
      const assertActiveTarget = async (): Promise<void> => {
        if (prbot) {
          assertKnowledgeEndpointsProvider(prbot, params.providerId)
          if (params.linkBot && activeBot) {
            await assertSelfTargetProjectMembership(
              service,
              prbot.access.bot,
              activeBot,
              projectKey
            )
          }
        } else if (activeBot) {
          assertBotMemoryProvider(activeBot, params.providerId)
          if (params.linkBot) {
            await assertSelfTargetProjectMembership(service, activeBot, activeBot, projectKey)
          }
        }
        if (dirIdentity) {
          await assertSyncDirectoryOwnership(service, activeBot, projectKey, dirIdentity)
        }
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
        await assertActiveTarget()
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
      await (prbot ? revalidate() : assertActiveTarget())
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
        if (prbot) {
          await revalidate()
        }
      }

      let linked = false
      if (params.linkBot && activeBot) {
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
