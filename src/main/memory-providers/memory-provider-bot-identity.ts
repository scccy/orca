import type { Bot } from '../../shared/bot-types'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { isBotOwnChat } from '../bots/bot-own-chat'
import type { SessionPartyReader } from '../runtime/orchestration/addressing/session-party-reader'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import type { ScopeResolverDeps } from './scope-resolver'

/** Asks the active provider whether this bot is actually linked to a KB for the project. Fail closed. */
export async function resolveProviderProjectLink(
  registry: MemoryProviderRegistry,
  bot: Bot,
  projectKey: string
): Promise<'ro' | 'rw' | null> {
  if (!bot.externalMemory?.on || !bot.externalMemory.providerId) {
    return null
  }
  const providerId = bot.externalMemory.providerId
  let entry
  try {
    entry = await registry.getActiveProvider(providerId)
  } catch {
    return null
  }
  if (!entry || entry.provider.descriptor.capabilities.sharedKnowledgeBase !== true) {
    return null
  }
  const listLinkedKBs = entry.provider.sharedKnowledge?.listLinkedKBs
  if (!listLinkedKBs) {
    return null
  }
  try {
    const auth = await registry.resolveAuthFor(providerId, bot.id)
    const kbs = await withTimeout(
      Promise.resolve(
        listLinkedKBs({
          botId: bot.id,
          projectKey,
          adminConfig: auth.adminConfig,
          adminSecrets: auth.adminSecrets,
          botConfig: bot.externalMemory.botConfig ?? {}
        })
      ),
      Math.min(entry.recallTimeoutMs, 3000),
      null
    )
    if (!Array.isArray(kbs)) {
      return null
    }
    return kbs.some((kb) => kb.projectKey === projectKey && kb.linkedBotIds.includes(bot.id))
      ? 'ro'
      : null
  } catch {
    return null
  }
}

/** Resolves a structured worker's bot only from a real, non-worker creator chat. */
export function resolveDispatchBotIdFor(
  deps: Pick<ScopeResolverDeps, 'bots' | 'getOrchestrationDb' | 'getSessionRecord'>,
  dispatchId: string
): string | null {
  const db = deps.getOrchestrationDb?.()
  if (!db) {
    return null
  }
  let creator: string | null = null
  try {
    let raw: unknown
    try {
      raw = db.db
        .prepare(`SELECT creator_orca_session_id, status FROM dispatch_contexts WHERE id = ?`)
        .get(dispatchId)
    } catch {
      raw = db.db
        .prepare(`SELECT creator_orca_session_id FROM dispatch_contexts WHERE id = ?`)
        .get(dispatchId)
    }
    if (!raw || typeof raw !== 'object') {
      return null
    }
    if ('status' in raw && raw.status !== 'pending' && raw.status !== 'dispatched') {
      return null
    }
    if ('creator_orca_session_id' in raw && typeof raw.creator_orca_session_id === 'string') {
      creator = raw.creator_orca_session_id
    }
  } catch {
    return null
  }
  if (!creator || !isOrcaSessionId(creator)) {
    return null
  }
  try {
    const worker = db.db
      .prepare(`SELECT 1 FROM dispatch_contexts WHERE assignee_orca_session_id = ? LIMIT 1`)
      .get(creator)
    if (worker) {
      return null
    }
  } catch {
    return null
  }
  const bots = deps.bots()
  const botChat = bots.find((candidate) => candidate.chatSessionId === creator)
  if (botChat) {
    return botChat.id
  }
  const record = deps.getSessionRecord?.(creator)
  if (!record) {
    return null
  }
  const bot = botOfHomeWorkspace(bots, record.location.workspaceId)
  if (!bot) {
    return null
  }
  if (bot.chatSessionId === creator) {
    return bot.id
  }
  const store = readAgentSessionRecordStore()
  const full = store?.getRecord(creator)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OrchestrationDbConnection exposes the session-party query surface isBotOwnChat reads.
  if (!full || !store || !isBotOwnChat(full, db as unknown as SessionPartyReader, store)) {
    return null
  }
  return bot.id
}
