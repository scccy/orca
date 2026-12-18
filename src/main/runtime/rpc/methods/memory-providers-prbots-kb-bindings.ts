import {
  MemoryProvidersBindProjectKbParams,
  MemoryProvidersDeleteProjectKbParams,
  MemoryProvidersUnbindProjectKbParams
} from '../../../../shared/rpc-contract/memory-providers-params'
import { defineMethod, notShared } from '../core'
import { assertKnowledgeWriteAccess } from './memory-providers-prbots-access'
import { updateBotLinkedProjectKeys } from './memory-providers-prbots-bot-links'
import {
  revalidateKnowledgeTarget,
  revalidateProjectKbTarget
} from './memory-providers-prbots-revalidation'
import {
  authFields,
  callProvider,
  DEGRADED_KB_DELETE_UNSUPPORTED,
  DEGRADED_PROVIDER_DISABLED,
  DEGRADED_SHARED_KNOWLEDGE_UNSUPPORTED,
  resolveSharedKnowledge
} from './memory-providers-prbots-support'

export const MEMORY_PROVIDER_PR_BOT_BINDING_METHODS = [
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
      const checked = params.kbId
        ? await revalidateProjectKbTarget(context, service, params, target, params.kbId)
        : await revalidateKnowledgeTarget(context, service, params, target)
      const result = await callProvider('deleteProjectKB', checked.timeoutMs, checked.auth, () =>
        checked.api!.deleteProjectKB!({
          projectKey: checked.access.projectKey,
          ...(params.kbId ? { kbId: params.kbId } : {}),
          ...authFields(checked.auth, checked.access.bot)
        })
      )
      await revalidateKnowledgeTarget(context, service, params, checked)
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
      await assertKnowledgeWriteAccess(service, target, params.providerId)
      const checked = params.kbId
        ? await revalidateProjectKbTarget(context, service, params, target, params.kbId, {
            allowTargetBot: true
          })
        : await revalidateKnowledgeTarget(context, service, params, target, {
            allowTargetBot: true
          })
      const checkedBot = checked.access.targetBot ?? checked.access.bot
      await assertKnowledgeWriteAccess(service, checked, params.providerId)
      const result = await callProvider('linkBotToProjectKB', checked.timeoutMs, checked.auth, () =>
        checked.api!.linkBotToProjectKB!({
          botId: checkedBot.id,
          projectKey: checked.access.projectKey,
          ...(params.kbId ? { kbId: params.kbId } : {}),
          permission: params.permission ?? 'ro',
          ...authFields(checked.auth, checkedBot)
        })
      )
      if (result.ok) {
        const fresh = await revalidateKnowledgeTarget(context, service, params, checked, {
          allowTargetBot: true
        })
        const freshBot = fresh.access.targetBot ?? fresh.access.bot
        await assertKnowledgeWriteAccess(service, fresh, params.providerId)
        await updateBotLinkedProjectKeys(
          context,
          freshBot,
          fresh.providerId,
          fresh.access.projectKey,
          true,
          fresh.targetBinding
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
      await assertKnowledgeWriteAccess(service, target, params.providerId)
      const checked = params.kbId
        ? await revalidateProjectKbTarget(context, service, params, target, params.kbId, {
            allowTargetBot: true
          })
        : await revalidateKnowledgeTarget(context, service, params, target, {
            allowTargetBot: true
          })
      const checkedBot = checked.access.targetBot ?? checked.access.bot
      await assertKnowledgeWriteAccess(service, checked, params.providerId)
      const result = await callProvider(
        'unlinkBotFromProjectKB',
        checked.timeoutMs,
        checked.auth,
        () =>
          checked.api!.unlinkBotFromProjectKB!({
            botId: checkedBot.id,
            projectKey: checked.access.projectKey,
            ...(params.kbId ? { kbId: params.kbId } : {}),
            ...authFields(checked.auth, checkedBot)
          })
      )
      if (result.ok) {
        const fresh = await revalidateKnowledgeTarget(context, service, params, checked, {
          allowTargetBot: true
        })
        const freshBot = fresh.access.targetBot ?? fresh.access.bot
        await assertKnowledgeWriteAccess(service, fresh, params.providerId)
        await updateBotLinkedProjectKeys(
          context,
          freshBot,
          fresh.providerId,
          fresh.access.projectKey,
          false,
          fresh.targetBinding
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
