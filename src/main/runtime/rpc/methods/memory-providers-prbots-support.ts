import type { Bot } from '../../../../shared/bot-types'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { redactMemoryProviderSecrets } from '../../../../shared/memory-providers/memory-provider-diagnostics'
import type {
  MemoryProviderResolvedAuth,
  SharedKnowledgeApi
} from '../../../../shared/memory-providers/memory-provider-interface'
import type { SharedKnowledgeDocument } from '../../../../shared/memory-providers/memory-provider-schemas'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { isBotOwnChat } from '../../../bots/bot-own-chat'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { InvalidArgumentError, type RpcContext } from '../core'
import { requireProviderEntry } from './memory-providers-admin'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'

export const DEGRADED_PROVIDER_DISABLED = 'provider_disabled'
export const DEGRADED_DOCS_UNSUPPORTED = 'provider_missing_shared_knowledge_docs'
export const DEGRADED_KB_DELETE_UNSUPPORTED = 'provider_missing_shared_knowledge_delete_kb'
export const DEGRADED_SHARED_KNOWLEDGE_UNSUPPORTED = 'provider_missing_shared_knowledge'

type KnowledgeAccess = {
  bot: Bot
  projectKey: string
  targetBot?: Bot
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

export async function resolveSharedKnowledge(
  context: RpcContext,
  service: MemoryProviderService,
  params: {
    providerId: string
    botId?: string
    projectKey?: string
    callerSessionId?: string
    actingBotId?: string
  },
  options?: { allowTargetBot?: boolean }
): Promise<{
  access: KnowledgeAccess
  providerId: string
  api: SharedKnowledgeApi | undefined
  auth: MemoryProviderResolvedAuth
  enabled: boolean
  timeoutMs: number
}> {
  const access = await resolveKnowledgeAccess(context, service, params, options)
  const entry = requireProviderEntry(service, params.providerId)
  const enabled = await service.configStore.isEnabled(params.providerId)
  const auth = await service.registry.resolveAuthFor(params.providerId, access.bot?.id)
  return {
    access,
    providerId: params.providerId,
    api: entry.provider.descriptor.capabilities.sharedKnowledgeBase
      ? entry.provider.sharedKnowledge
      : undefined,
    auth,
    enabled,
    timeoutMs: entry.recallTimeoutMs
  }
}

export function supportsDocuments(
  api: SharedKnowledgeApi | undefined
): api is SharedKnowledgeApi & {
  listDocuments: NonNullable<SharedKnowledgeApi['listDocuments']>
  getDocument: NonNullable<SharedKnowledgeApi['getDocument']>
  createDocument: NonNullable<SharedKnowledgeApi['createDocument']>
  updateDocument: NonNullable<SharedKnowledgeApi['updateDocument']>
  deleteDocument: NonNullable<SharedKnowledgeApi['deleteDocument']>
} {
  return Boolean(
    api?.listDocuments &&
    api.getDocument &&
    api.createDocument &&
    api.updateDocument &&
    api.deleteDocument
  )
}

function safeErrorMessage(error: unknown, auth: MemoryProviderResolvedAuth): string {
  const message = error instanceof Error ? error.message : String(error)
  return redactMemoryProviderSecrets(message, {
    secretValues: [
      ...Object.values(auth.adminSecrets ?? {}),
      ...Object.values(auth.botSecrets ?? {})
    ]
  })
}

export async function callProvider<T>(
  label: string,
  timeoutMs: number,
  auth: MemoryProviderResolvedAuth,
  run: () => Promise<T>
): Promise<T> {
  const outcome = await withTimeout(
    run().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error })
    ),
    timeoutMs,
    {
      ok: false as const,
      error: new Error(`Memory provider ${label} timed out`)
    }
  )
  if (!outcome.ok) {
    throw new Error(safeErrorMessage(outcome.error, auth))
  }
  return outcome.value
}

export function authFields(
  auth: MemoryProviderResolvedAuth,
  bot: Bot | undefined
): {
  adminConfig?: MemoryProviderResolvedAuth['adminConfig']
  adminSecrets?: Record<string, string>
  botConfig?: MemoryProviderResolvedAuth['botConfig']
} {
  return {
    ...(auth.adminConfig ? { adminConfig: auth.adminConfig } : {}),
    ...(auth.adminSecrets ? { adminSecrets: auth.adminSecrets } : {}),
    ...(bot?.externalMemory?.botConfig ? { botConfig: bot.externalMemory.botConfig } : {})
  }
}

export type SharedKnowledgeTarget = {
  access: KnowledgeAccess
  providerId: string
  api: SharedKnowledgeApi | undefined
  auth: MemoryProviderResolvedAuth
  enabled: boolean
  timeoutMs: number
}

export async function assertProjectKb(target: SharedKnowledgeTarget, kbId?: string): Promise<void> {
  if (!kbId) {
    return
  }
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
  if (!kbs.some((kb) => kb.projectKey === target.access.projectKey && kb.kbId === kbId)) {
    throw new InvalidArgumentError(
      `Knowledge base "${kbId}" does not belong to project "${target.access.projectKey}"`
    )
  }
}

export async function requireProjectDocument(
  target: SharedKnowledgeTarget,
  params: { documentId: string; kbId?: string }
): Promise<SharedKnowledgeDocument> {
  const api = target.api
  if (!api?.getDocument) {
    throw new InvalidArgumentError('Memory provider does not support project documents')
  }
  const existing = await callProvider('getDocument', target.timeoutMs, target.auth, () =>
    api.getDocument!({
      projectKey: target.access.projectKey,
      ...(params.kbId ? { kbId: params.kbId } : {}),
      documentId: params.documentId,
      ...authFields(target.auth, target.access.bot)
    })
  )
  if (
    !existing ||
    existing.projectKey !== target.access.projectKey ||
    (params.kbId !== undefined && existing.kbId !== params.kbId)
  ) {
    throw new InvalidArgumentError(
      `Project document "${params.documentId}" does not belong to project "${target.access.projectKey}"`
    )
  }
  return existing
}

export async function ensureProjectKb(
  target: SharedKnowledgeTarget,
  projectName?: string
): Promise<{ kbId: string; created: boolean }> {
  const api = target.api
  if (!api?.ensureProjectKB) {
    throw new InvalidArgumentError('Memory provider does not support project knowledge bases')
  }
  const { adminConfig, adminSecrets } = authFields(target.auth, target.access.bot)
  const result = await callProvider('ensureProjectKB', target.timeoutMs, target.auth, () =>
    api.ensureProjectKB({
      projectKey: target.access.projectKey,
      ...(projectName ? { projectName } : {}),
      ...(adminConfig ? { adminConfig } : {}),
      ...(adminSecrets ? { adminSecrets } : {})
    })
  )
  if (!result.kbId) {
    throw new InvalidArgumentError('Memory provider did not return a project knowledge base id')
  }
  return { kbId: result.kbId, created: result.created === true }
}
