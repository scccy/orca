import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { InvalidArgumentError, type RpcContext } from '../core'
import { assertProjectKb } from './memory-providers-prbots-support'
import {
  resolveSharedKnowledge,
  sameTargetBinding,
  type KnowledgeTargetParams,
  type SharedKnowledgeTarget
} from './memory-providers-prbots-access'

export type KnowledgeTargetRevalidationOptions = {
  allowTargetBot?: boolean
  resolveTarget?: (params: KnowledgeTargetParams) => Promise<SharedKnowledgeTarget>
}

export async function revalidateKnowledgeTarget(
  context: RpcContext,
  service: MemoryProviderService,
  params: KnowledgeTargetParams,
  initial: SharedKnowledgeTarget,
  options?: KnowledgeTargetRevalidationOptions
): Promise<SharedKnowledgeTarget> {
  const next = options?.resolveTarget
    ? await options.resolveTarget(params)
    : await resolveSharedKnowledge(context, service, params, options)
  if (next.access.bot.id !== initial.access.bot.id) {
    throw new InvalidArgumentError('PRBot caller identity changed during the operation')
  }
  if (next.access.projectKey !== initial.access.projectKey) {
    throw new InvalidArgumentError('PRBot project authorization changed during the operation')
  }
  if ((next.access.targetBot?.id ?? null) !== (initial.access.targetBot?.id ?? null)) {
    throw new InvalidArgumentError('PRBot target bot changed during the operation')
  }
  if (next.providerId !== initial.providerId) {
    throw new InvalidArgumentError('Memory provider changed during the operation')
  }
  if (!next.enabled) {
    throw new InvalidArgumentError('Memory provider is no longer enabled')
  }
  if (!next.api) {
    throw new InvalidArgumentError('Memory provider no longer supports project knowledge bases')
  }
  if (!sameTargetBinding(next.targetBinding, initial.targetBinding)) {
    const botId = initial.targetBinding?.botId ?? initial.access.bot.id
    throw new InvalidArgumentError(
      `Bot "${botId}" memory configuration or project changed during the operation`
    )
  }
  return next
}

export async function revalidateProjectKbTarget(
  context: RpcContext,
  service: MemoryProviderService,
  params: KnowledgeTargetParams,
  initial: SharedKnowledgeTarget,
  kbId: string,
  options?: KnowledgeTargetRevalidationOptions
): Promise<SharedKnowledgeTarget> {
  const fresh = await revalidateKnowledgeTarget(context, service, params, initial, options)
  await assertProjectKb(fresh, kbId)
  return revalidateKnowledgeTarget(context, service, params, fresh, options)
}
