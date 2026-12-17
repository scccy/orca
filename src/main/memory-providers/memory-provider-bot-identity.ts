import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { isBotOwnChat } from '../bots/bot-own-chat'
import type { SessionPartyReader } from '../runtime/orchestration/addressing/session-party-reader'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { ScopeResolverDeps } from './scope-resolver'

/** Resolves a structured worker's bot only from a real, non-worker creator chat. */
export function resolveDispatchBotIdFor(
  deps: Pick<ScopeResolverDeps, 'bots' | 'getOrchestrationDb' | 'getSessionRecord'>,
  dispatchId: string
): string | null {
  const db = deps.getOrchestrationDb?.()
  if (!db) {
    return null
  }
  let raw: unknown
  try {
    raw = db.db
      .prepare(`SELECT creator_orca_session_id FROM dispatch_contexts WHERE id = ?`)
      .get(dispatchId)
  } catch {
    return null
  }
  const creator =
    raw &&
    typeof raw === 'object' &&
    'creator_orca_session_id' in raw &&
    typeof raw.creator_orca_session_id === 'string'
      ? raw.creator_orca_session_id
      : null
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
  const record = deps.getSessionRecord?.(creator)
  if (!record) {
    return null
  }
  const bot = botOfHomeWorkspace(deps.bots(), record.location.workspaceId)
  if (!bot) {
    return null
  }
  if (bot.chatSessionId !== creator) {
    const store = readAgentSessionRecordStore()
    const full = store?.getRecord(creator)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OrchestrationDbConnection exposes the session-party query surface isBotOwnChat reads.
    if (!full || !store || !isBotOwnChat(full, db as unknown as SessionPartyReader, store)) {
      return null
    }
  }
  return bot.id
}
