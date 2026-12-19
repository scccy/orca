import type { Bot } from '../../../../shared/bot-types'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { InvalidArgumentError, type RpcContext } from '../core'
import { localDesktopOwnerOnly } from './bots-caller-gates'
import {
  assertKnowledgeWriteAccess,
  type KnowledgeTargetParams,
  type SharedKnowledgeTarget
} from './memory-providers-prbots-access'
import { updateBotLinkedProjectKeys } from './memory-providers-prbots-bot-links'
import {
  assertOwnerExpectedBank,
  assertOwnerBindingTarget,
  OWNER_KB_BINDING_REFUSAL,
  type OwnerBankPeer,
  resolveOwnerProjectKbId,
  resolveOwnerSharedKnowledge,
  snapshotSharedBankPeers,
  syncSharedBankPeers
} from './memory-providers-prbots-owner-kb'
import {
  type KnowledgeTargetRevalidationOptions,
  revalidateKnowledgeTarget,
  revalidateProjectKbTarget
} from './memory-providers-prbots-revalidation'
import { resolveSharedKnowledge } from './memory-providers-prbots-support'

export type BindingMode = 'bind' | 'unbind'

export type BindingParams = KnowledgeTargetParams & {
  providerId: string
  botId?: string
  projectKey?: string
  kbId?: string
  permission?: 'ro' | 'rw'
  expectedBankId?: string
}

export type BindingInvocation = {
  owner: boolean
  target: SharedKnowledgeTarget
  bot: Bot
  revalidateOptions: KnowledgeTargetRevalidationOptions
}

export async function resolveBindingInvocation(
  context: RpcContext,
  service: MemoryProviderService,
  params: BindingParams,
  mode: BindingMode
): Promise<BindingInvocation> {
  const desktopCaller = context.caller?.kind === 'desktop'
  if (desktopCaller) {
    localDesktopOwnerOnly(context, OWNER_KB_BINDING_REFUSAL)
  }
  const owner = desktopCaller
  const revalidateOptions: KnowledgeTargetRevalidationOptions = owner
    ? { resolveTarget: (next) => resolveOwnerSharedKnowledge(context, service, next) }
    : { allowTargetBot: true }
  const target = owner
    ? await resolveOwnerSharedKnowledge(context, service, params)
    : await resolveSharedKnowledge(context, service, params, { allowTargetBot: true })
  const bot = target.access.targetBot ?? target.access.bot
  if (owner) {
    assertOwnerBindingTarget(bot, params.providerId, mode)
    if (mode === 'bind' && params.permission !== undefined && params.permission !== 'ro') {
      throw new InvalidArgumentError('Project knowledge bases can only be linked read-only')
    }
    assertOwnerExpectedBank(service, bot, params.providerId, params.expectedBankId)
  }
  return { owner, target, bot, revalidateOptions }
}

export async function prepareBindingWrite(
  context: RpcContext,
  service: MemoryProviderService,
  params: BindingParams,
  invocation: BindingInvocation
): Promise<{
  checked: SharedKnowledgeTarget
  checkedBot: Bot
  kbId: string | undefined
  peers: OwnerBankPeer[]
}> {
  const { owner, target, revalidateOptions } = invocation
  if (!owner) {
    await assertKnowledgeWriteAccess(service, target, params.providerId)
  }
  const kbId = owner ? await resolveOwnerProjectKbId(target, params.kbId) : params.kbId
  const checked = kbId
    ? await revalidateProjectKbTarget(context, service, params, target, kbId, revalidateOptions)
    : await revalidateKnowledgeTarget(context, service, params, target, revalidateOptions)
  const checkedBot = checked.access.targetBot ?? checked.access.bot
  if (owner) {
    assertOwnerExpectedBank(service, checkedBot, params.providerId, params.expectedBankId)
  }
  if (!owner) {
    await assertKnowledgeWriteAccess(service, checked, params.providerId)
  }
  const peers = owner
    ? await snapshotSharedBankPeers(
        context,
        service,
        params.providerId,
        checkedBot,
        checked.access.projectKey
      )
    : []
  return { checked, checkedBot, kbId, peers }
}

export async function finalizeBindingWrite(
  context: RpcContext,
  service: MemoryProviderService,
  params: BindingParams,
  invocation: BindingInvocation,
  prepared: Awaited<ReturnType<typeof prepareBindingWrite>>,
  linked: boolean
): Promise<void> {
  const { owner, revalidateOptions } = invocation
  const { checked, kbId, peers } = prepared
  const fresh = owner
    ? await revalidateProjectKbTarget(context, service, params, checked, kbId!, revalidateOptions)
    : await revalidateKnowledgeTarget(context, service, params, checked, revalidateOptions)
  const freshBot = fresh.access.targetBot ?? fresh.access.bot
  if (!owner) {
    await assertKnowledgeWriteAccess(service, fresh, params.providerId)
  }
  await updateBotLinkedProjectKeys(
    context,
    freshBot,
    fresh.providerId,
    fresh.access.projectKey,
    linked,
    fresh.targetBinding
  )
  if (owner) {
    await syncSharedBankPeers(context, peers, fresh.providerId, fresh.access.projectKey, linked)
  }
}
