import type { Bot } from '../../shared/bot-types'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { isBotOwnChat } from '../bots/bot-own-chat'
import type { SessionPartyReader } from '../runtime/orchestration/addressing/session-party-reader'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { ScopeResolverDeps } from './scope-resolver'

export type MemoryDispatchRecord = {
  dispatchId: string
  runId: string
  creatorOrcaSessionId: string
  status: string
  worktreeId?: string
}

type DispatchDeps = Pick<ScopeResolverDeps, 'bots' | 'getOrchestrationDb' | 'getSessionRecord'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function worktreeIdOf(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || !('worktree_id' in value)) {
    return undefined
  }
  const raw = value.worktree_id
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
}

function readDispatchWorktreeId(
  db: NonNullable<ReturnType<NonNullable<ScopeResolverDeps['getOrchestrationDb']>>>,
  dispatchId: string
): string | undefined {
  const queries = [
    `SELECT COALESCE(worktree_id, CASE WHEN json_valid(start_options) THEN json_extract(start_options, '$.resolvedWorktreeId') END) AS worktree_id FROM worker_dispatches WHERE dispatch_id = ?`,
    `SELECT worktree_id FROM worker_dispatches WHERE dispatch_id = ?`,
    `SELECT worktree_id FROM remote_dispatch_attachments WHERE dispatch_id = ?`
  ]
  for (const sql of queries) {
    try {
      const worktreeId = worktreeIdOf(db.db.prepare(sql).get(dispatchId))
      if (worktreeId) {
        return worktreeId
      }
    } catch {
      // Older orchestration databases may lack a table or column; try the next source.
    }
  }
  return undefined
}

export function readDispatchRecord(
  deps: Pick<ScopeResolverDeps, 'getOrchestrationDb'>,
  dispatchId: string
): MemoryDispatchRecord | null {
  const db = deps.getOrchestrationDb?.()
  if (!db || !dispatchId) {
    return null
  }
  let raw: unknown
  try {
    raw = db.db
      .prepare(`SELECT run_id, creator_orca_session_id, status FROM dispatch_contexts WHERE id = ?`)
      .get(dispatchId)
  } catch {
    try {
      raw = db.db
        .prepare(`SELECT run_id, creator_orca_session_id FROM dispatch_contexts WHERE id = ?`)
        .get(dispatchId)
    } catch {
      try {
        raw = db.db
          .prepare(`SELECT creator_orca_session_id FROM dispatch_contexts WHERE id = ?`)
          .get(dispatchId)
      } catch {
        return null
      }
    }
  }
  if (!isRecord(raw)) {
    return null
  }
  const row = raw
  const creator = typeof row.creator_orca_session_id === 'string' ? row.creator_orca_session_id : ''
  const runId = typeof row.run_id === 'string' ? row.run_id.trim() : ''
  if (!creator) {
    return null
  }
  const status = typeof row.status === 'string' ? row.status : ''
  const worktreeId = readDispatchWorktreeId(db, dispatchId)
  return {
    dispatchId,
    runId,
    creatorOrcaSessionId: creator,
    status,
    ...(worktreeId ? { worktreeId } : {})
  }
}

/** Maps a trusted dispatch creator chat to its bot, independent of the dispatch lifecycle status. */
export function resolveDispatchCreatorBotId(deps: DispatchDeps, creator: string): string | null {
  const db = deps.getOrchestrationDb?.()
  if (!db || !creator || !isOrcaSessionId(creator)) {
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

export function resolveDispatchCreatorBot(
  deps: DispatchDeps,
  record: MemoryDispatchRecord
): Bot | null {
  const botId = resolveDispatchCreatorBotId(deps, record.creatorOrcaSessionId)
  return botId ? (deps.bots().find((candidate) => candidate.id === botId) ?? null) : null
}

export function resolveBindingDispatchIdentity(
  deps: Pick<ScopeResolverDeps, 'getOrchestrationDb'>,
  binding: { dispatchId: string; worktreeId?: string }
): { dispatchId: string; runId: string; worktreeId?: string } | null {
  const record = readDispatchRecord(deps, binding.dispatchId)
  if (!record?.runId) {
    return null
  }
  if (record.worktreeId && binding.worktreeId && record.worktreeId !== binding.worktreeId) {
    return null
  }
  const worktreeId = binding.worktreeId ?? record.worktreeId
  return {
    dispatchId: binding.dispatchId,
    runId: record.runId,
    ...(worktreeId ? { worktreeId } : {})
  }
}
