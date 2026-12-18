import type { Bot } from '../../../../shared/bot-types'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import type {
  MemoryProviderResolvedAuth,
  SharedKnowledgeApi
} from '../../../../shared/memory-providers/memory-provider-interface'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { isBotOwnChat } from '../../../bots/bot-own-chat'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { InvalidArgumentError, type RpcContext } from '../core'
import { requireProviderEntry } from './memory-providers-admin'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'

export type KnowledgeAccess = {
  bot: Bot
  projectKey: string
  targetBot?: Bot
}

export type TargetBotBindingSnapshot = {
  botId: string
  projectId: string | null
  providerId: string | null
  botConfigSignature: string
  externalMemoryOn: boolean
  belongsToProject: boolean
}

export type SharedKnowledgeTarget = {
  access: KnowledgeAccess
  providerId: string
  api: SharedKnowledgeApi | undefined
  auth: MemoryProviderResolvedAuth
  enabled: boolean
  timeoutMs: number
  targetBinding?: TargetBotBindingSnapshot
}

export type KnowledgeTargetParams = {
  providerId: string
  botId?: string
  projectKey?: string
  callerSessionId?: string
  actingBotId?: string
}

export function trustedBotSessionId(context: RpcContext): string {
  if (context.pairedDeviceId !== undefined) {
    throw new InvalidArgumentError('PRBot operations require the host-local bot chat session')
  }
  const caller = sessionCallerOf(context.orchestrationCaller)
  if (!caller || !isOrcaSessionId(caller.sessionId)) {
    throw new InvalidArgumentError('PRBot operations require a trusted PRBot chat session')
  }
  return caller.sessionId
}

export async function resolveKnowledgeAccess(
  context: RpcContext,
  service: MemoryProviderService,
  params: {
    botId?: string
    projectKey?: string
    callerSessionId?: string
    actingBotId?: string
  },
  options?: { allowTargetBot?: boolean }
): Promise<KnowledgeAccess> {
  const bots = context.runtime.bots.list()
  const sessionId = trustedBotSessionId(context)
  if (params.callerSessionId !== undefined && params.callerSessionId !== sessionId) {
    throw new InvalidArgumentError('Caller session does not match the trusted request session')
  }
  const callerBotId = service.resolveCallerBotId(sessionId)
  if (!callerBotId) {
    throw new InvalidArgumentError('Caller session is not a bot chat')
  }
  if (params.actingBotId && params.actingBotId !== callerBotId) {
    throw new InvalidArgumentError('PRBot caller identity does not match the session bot')
  }
  const bot = bots.find((candidate) => candidate.id === callerBotId)
  if (!bot) {
    throw new InvalidArgumentError(`Bot "${callerBotId}" not found`)
  }
  const store = readAgentSessionRecordStore()
  if (store) {
    const record = store.getRecord(sessionId)
    if (!record || !isBotOwnChat(record, context.runtime.getOrchestrationDb(), store)) {
      throw new InvalidArgumentError('PRBot operations require the bot own chat')
    }
  }
  const authorization = await service.configStore.getPrBotAuthorization(bot.id)
  if (!authorization) {
    throw new InvalidArgumentError(`Bot "${bot.id}" is not an authorized PRBot`)
  }
  let targetBot: Bot | undefined
  if (params.botId && params.botId !== bot.id) {
    if (!options?.allowTargetBot) {
      throw new InvalidArgumentError('A PRBot can only manage its own bindings')
    }
    targetBot = bots.find((candidate) => candidate.id === params.botId)
    if (!targetBot) {
      throw new InvalidArgumentError(`Bot "${params.botId}" not found`)
    }
    if (!(await service.botProjectKeys(targetBot)).includes(authorization.projectKey)) {
      throw new InvalidArgumentError(
        `Bot "${params.botId}" does not belong to project "${authorization.projectKey}"`
      )
    }
  }
  if (params.projectKey && params.projectKey !== authorization.projectKey) {
    throw new InvalidArgumentError('PRBot is not authorized for the requested project')
  }
  return { bot, projectKey: authorization.projectKey, ...(targetBot ? { targetBot } : {}) }
}

function botConfigSignature(config: Record<string, string | boolean> | undefined): string {
  if (!config) {
    return 'null'
  }
  return JSON.stringify(
    Object.keys(config)
      .sort()
      .map((key) => [key, config[key]])
  )
}

export async function snapshotTargetBinding(
  service: MemoryProviderService,
  bot: Bot,
  projectKey: string
): Promise<TargetBotBindingSnapshot> {
  const projectKeys = await service.botProjectKeys(bot)
  return {
    botId: bot.id,
    projectId: bot.projectId ?? null,
    providerId: bot.externalMemory?.providerId ?? null,
    botConfigSignature: botConfigSignature(bot.externalMemory?.botConfig),
    externalMemoryOn: bot.externalMemory?.on ?? false,
    belongsToProject: projectKeys.includes(projectKey)
  }
}

export function matchesTargetBinding(bot: Bot, expected: TargetBotBindingSnapshot): boolean {
  return (
    bot.id === expected.botId &&
    (bot.projectId ?? null) === expected.projectId &&
    (bot.externalMemory?.providerId ?? null) === expected.providerId &&
    botConfigSignature(bot.externalMemory?.botConfig) === expected.botConfigSignature &&
    (bot.externalMemory?.on ?? false) === expected.externalMemoryOn
  )
}

export function sameTargetBinding(
  left: TargetBotBindingSnapshot | undefined,
  right: TargetBotBindingSnapshot | undefined
): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.botId === right.botId &&
    left.projectId === right.projectId &&
    left.providerId === right.providerId &&
    left.botConfigSignature === right.botConfigSignature &&
    left.externalMemoryOn === right.externalMemoryOn &&
    left.belongsToProject === right.belongsToProject
  )
}

export async function resolveSharedKnowledge(
  context: RpcContext,
  service: MemoryProviderService,
  params: KnowledgeTargetParams,
  options?: { allowTargetBot?: boolean }
): Promise<SharedKnowledgeTarget> {
  const access = await resolveKnowledgeAccess(context, service, params, options)
  const targetBot = access.targetBot ?? access.bot
  const entry = requireProviderEntry(service, params.providerId)
  const enabled = await service.configStore.isEnabled(params.providerId)
  const auth = await service.registry.resolveAuthFor(params.providerId, access.bot?.id)
  const targetBinding = await snapshotTargetBinding(service, targetBot, access.projectKey)
  return {
    access,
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

export function assertBotMemoryProvider(bot: Bot, providerId: string): void {
  const configured = bot.externalMemory?.providerId
  if (configured && configured !== providerId) {
    throw new InvalidArgumentError(
      `Bot "${bot.id}" is configured for memory provider that does not match "${providerId}"`
    )
  }
}

export function assertKnowledgeEndpointsProvider(
  target: SharedKnowledgeTarget,
  providerId: string
): void {
  assertBotMemoryProvider(target.access.bot, providerId)
  const targetBot = target.access.targetBot
  if (targetBot && targetBot.id !== target.access.bot.id) {
    assertBotMemoryProvider(targetBot, providerId)
  }
}

export async function assertSelfTargetProjectMembership(
  service: MemoryProviderService,
  callerBot: Bot,
  targetBot: Bot,
  projectKey: string
): Promise<void> {
  if (targetBot.id !== callerBot.id || !targetBot.projectId) {
    return
  }
  const projectKeys = await service.botProjectKeys(targetBot)
  if (!projectKeys.includes(projectKey)) {
    throw new InvalidArgumentError(
      `Bot "${targetBot.id}" does not belong to project "${projectKey}"`
    )
  }
}

export async function assertKnowledgeWriteAccess(
  service: MemoryProviderService,
  target: SharedKnowledgeTarget,
  providerId: string
): Promise<void> {
  assertKnowledgeEndpointsProvider(target, providerId)
  await assertSelfTargetProjectMembership(
    service,
    target.access.bot,
    target.access.targetBot ?? target.access.bot,
    target.access.projectKey
  )
}
