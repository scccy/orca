import {
  MemoryProvidersBindProjectKbParams,
  MemoryProvidersDeleteProjectKbParams,
  MemoryProvidersUnbindProjectKbParams
} from '../../../../shared/rpc-contract/memory-providers-params'
import { defineMethod, notShared } from '../core'
import {
  finalizeBindingWrite,
  prepareBindingWrite,
  resolveBindingInvocation
} from './memory-providers-prbots-kb-binding-flow'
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
    ...notShared('host-admin'),
    params: MemoryProvidersBindProjectKbParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const invocation = await resolveBindingInvocation(context, service, params, 'bind')
      const { target, bot } = invocation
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
      const prepared = await prepareBindingWrite(context, service, params, invocation)
      const { checked, checkedBot, kbId } = prepared
      const result = await callProvider('linkBotToProjectKB', checked.timeoutMs, checked.auth, () =>
        checked.api!.linkBotToProjectKB!({
          botId: checkedBot.id,
          projectKey: checked.access.projectKey,
          ...(kbId ? { kbId } : {}),
          permission: params.permission ?? 'ro',
          ...authFields(checked.auth, checkedBot)
        })
      )
      if (result.ok) {
        await finalizeBindingWrite(context, service, params, invocation, prepared, true)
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
    ...notShared('host-admin'),
    params: MemoryProvidersUnbindProjectKbParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const invocation = await resolveBindingInvocation(context, service, params, 'unbind')
      const { target, bot } = invocation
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
      const prepared = await prepareBindingWrite(context, service, params, invocation)
      const { checked, checkedBot, kbId } = prepared
      const result = await callProvider(
        'unlinkBotFromProjectKB',
        checked.timeoutMs,
        checked.auth,
        () =>
          checked.api!.unlinkBotFromProjectKB!({
            botId: checkedBot.id,
            projectKey: checked.access.projectKey,
            ...(kbId ? { kbId } : {}),
            ...authFields(checked.auth, checkedBot)
          })
      )
      if (result.ok) {
        await finalizeBindingWrite(context, service, params, invocation, prepared, false)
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
