import type { Bot } from '../../../../shared/bot-types'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { InvalidArgumentError, type RpcContext } from '../core'
import { requireProviderEntry } from './memory-providers-admin'
import {
  assertBotMemoryProvider,
  snapshotTargetBinding,
  type KnowledgeTargetParams,
  type SharedKnowledgeTarget,
  type TargetBotBindingSnapshot
} from './memory-providers-prbots-access'
import { authFields, callProvider } from './memory-providers-prbots-support'
import { updateBotLinkedProjectKeys } from './memory-providers-prbots-bot-links'

export const OWNER_KB_BINDING_REFUSAL =
  'Only the local desktop owner can manage project knowledge base links from memory settings'

export async function resolveOwnerSharedKnowledge(
  context: RpcContext,
  service: MemoryProviderService,
  params: KnowledgeTargetParams
): Promise<SharedKnowledgeTarget> {
  if (!params.botId) {
    throw new InvalidArgumentError('botId is required to manage project knowledge base links')
  }
  if (!params.projectKey) {
    throw new InvalidArgumentError('projectKey is required to manage project knowledge base links')
  }
  if (params.callerSessionId !== undefined || params.actingBotId !== undefined) {
    throw new InvalidArgumentError(
      'Owner project knowledge base operations do not accept PRBot caller identity'
    )
  }
  const bot = context.runtime.bots.list().find((candidate) => candidate.id === params.botId)
  if (!bot) {
    throw new InvalidArgumentError(`Bot "${params.botId}" not found`)
  }
  assertBotMemoryProvider(bot, params.providerId)
  const entry = requireProviderEntry(service, params.providerId)
  const enabled = await service.configStore.isEnabled(params.providerId)
  const auth = await service.registry.resolveAuthFor(params.providerId, bot.id)
  const targetBinding = await snapshotTargetBinding(service, bot, params.projectKey)
  return {
    access: { bot, projectKey: params.projectKey },
    providerId: params.providerId,
    api: entry.provider.descriptor.capabilities.sharedKnowledgeBase
      ? entry.provider.sharedKnowledge
      : undefined,
    auth,
    enabled,
    timeoutMs: entry.recallTimeoutMs,
    targetBinding
  }
}

export function assertOwnerBindingTarget(
  bot: Bot,
  providerId: string,
  mode: 'bind' | 'unbind'
): void {
  assertBotMemoryProvider(bot, providerId)
  if (
    mode === 'bind' &&
    (bot.externalMemory?.on !== true || bot.externalMemory.providerId !== providerId)
  ) {
    throw new InvalidArgumentError(
      `Bot "${bot.id}" is not authorized for memory provider "${providerId}"`
    )
  }
}

export async function resolveOwnerProjectKbId(
  target: SharedKnowledgeTarget,
  requestedKbId: string | undefined
): Promise<string> {
  const api = target.api
  if (!api?.listLinkedKBs) {
    throw new InvalidArgumentError('Memory provider does not support project knowledge bases')
  }
  const kbs = await callProvider('listLinkedKBs', target.timeoutMs, target.auth, () =>
    api.listLinkedKBs!({
      projectKey: target.access.projectKey,
      ...authFields(target.auth, target.access.bot)
    })
  )
  const projectKbs = kbs.filter((kb) => kb.projectKey === target.access.projectKey)
  const match = requestedKbId ? projectKbs.find((kb) => kb.kbId === requestedKbId) : projectKbs[0]
  if (!match) {
    throw new InvalidArgumentError(
      requestedKbId
        ? `Knowledge base "${requestedKbId}" does not belong to project "${target.access.projectKey}"`
        : `Project "${target.access.projectKey}" has no knowledge base in memory provider "${target.providerId}"`
    )
  }
  return match.kbId
}

function ownerEffectiveBankId(bot: Bot, uniqueFieldKey: string | undefined): string {
  const raw = uniqueFieldKey ? bot.externalMemory?.botConfig?.[uniqueFieldKey] : undefined
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  return trimmed || `orca::bot::${bot.id}`
}

function uniqueBankFieldKey(
  service: MemoryProviderService,
  providerId: string
): string | undefined {
  const entry = requireProviderEntry(service, providerId)
  return entry.provider.descriptor.botConfigSchema.find((field) => field.uniquePerBot)?.key
}

// selected bank is a consistency precondition only; it never chooses the write target
export function assertOwnerExpectedBank(
  service: MemoryProviderService,
  bot: Bot,
  providerId: string,
  expectedBankId: string | undefined
): void {
  if (!expectedBankId) {
    throw new InvalidArgumentError(
      'expectedBankId is required to manage project knowledge base links'
    )
  }
  const actual = ownerEffectiveBankId(bot, uniqueBankFieldKey(service, providerId))
  if (actual !== expectedBankId) {
    throw new InvalidArgumentError(`Bot "${bot.id}" memory bank changed during the operation`)
  }
}

export type OwnerBankPeer = { bot: Bot; binding: TargetBotBindingSnapshot }

export async function snapshotSharedBankPeers(
  context: RpcContext,
  service: MemoryProviderService,
  providerId: string,
  targetBot: Bot,
  projectKey: string
): Promise<OwnerBankPeer[]> {
  const uniqueKey = uniqueBankFieldKey(service, providerId)
  if (!uniqueKey) {
    return []
  }
  const bankId = ownerEffectiveBankId(targetBot, uniqueKey)
  const peers: OwnerBankPeer[] = []
  for (const candidate of context.runtime.bots.list()) {
    if (candidate.id === targetBot.id) {
      continue
    }
    if (candidate.externalMemory?.providerId !== providerId) {
      continue
    }
    if (ownerEffectiveBankId(candidate, uniqueKey) !== bankId) {
      continue
    }
    peers.push({
      bot: candidate,
      binding: await snapshotTargetBinding(service, candidate, projectKey)
    })
  }
  return peers
}

export async function syncSharedBankPeers(
  context: RpcContext,
  peers: OwnerBankPeer[],
  providerId: string,
  projectKey: string,
  linked: boolean
): Promise<void> {
  for (const peer of peers) {
    const current = context.runtime.bots.list().find((candidate) => candidate.id === peer.bot.id)
    if (!current) {
      throw new InvalidArgumentError(
        `Bot "${peer.bot.id}" memory configuration or project changed during the operation`
      )
    }
    await updateBotLinkedProjectKeys(context, current, providerId, projectKey, linked, peer.binding)
  }
}
