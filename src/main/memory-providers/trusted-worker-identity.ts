import type { Bot } from '../../shared/bot-types'
import { readDispatchRecord } from './memory-dispatch-identity'
import { resolveDispatchBotIdFor } from './memory-provider-bot-identity'
import type { ResolvedScopeInput, ScopeResolverDeps } from './memory-scope-resolution'

export type TrustedWorkerIdentity = {
  bot: Bot
  dispatchId: string
  runId: string
  worktreeId?: string
}

export function lookupTrustedWorkerBot(
  deps: ScopeResolverDeps,
  input: ResolvedScopeInput,
  bots: readonly Bot[]
): Bot | null {
  return lookupTrustedWorkerIdentity(deps, input, bots)?.bot ?? null
}

export function lookupTrustedWorkerIdentity(
  deps: ScopeResolverDeps,
  input: ResolvedScopeInput,
  bots: readonly Bot[]
): TrustedWorkerIdentity | null {
  const db = deps.getOrchestrationDb?.() ?? null
  if (!db) {
    return null
  }
  const candidateSessions = [input.sessionId, input.lineageRootId].filter(
    (value): value is string => Boolean(value)
  )
  if (candidateSessions.length === 0) {
    return null
  }
  let dispatchIds: string[] = []
  try {
    dispatchIds = db.db
      .prepare(
        `SELECT id FROM dispatch_contexts
            WHERE assignee_orca_session_id IN (SELECT value FROM json_each(?))
            ORDER BY created_at DESC
            LIMIT 5`
      )
      .all(JSON.stringify(candidateSessions))
      .map((row) =>
        row !== null && typeof row === 'object' && 'id' in row && typeof row.id === 'string'
          ? row.id
          : null
      )
      .filter((id): id is string => id !== null)
  } catch {
    return null
  }
  for (const dispatchId of dispatchIds) {
    const botId = resolveDispatchBotIdFor(deps, dispatchId)
    const bot = botId ? bots.find((candidate) => candidate.id === botId) : null
    if (bot) {
      const record = readDispatchRecord(deps, dispatchId)
      if (!record?.runId) {
        continue
      }
      return {
        bot,
        dispatchId,
        runId: record.runId,
        ...(record.worktreeId ? { worktreeId: record.worktreeId } : {})
      }
    }
  }
  return null
}
