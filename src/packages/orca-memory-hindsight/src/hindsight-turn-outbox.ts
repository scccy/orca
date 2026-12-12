import type { HindsightHttpClient } from './hindsight-client.js'
import type { HindsightRetainRequest } from './hindsight-types.js'
import type { MemoryAfterTurnInput, MemoryProviderResolvedAuth } from './memory-provider-spi.js'
import { buildAfterTurnRetain } from './provider-config-auth.js'
import { formatTurnMessages, LocalSessionStagingBuffer } from './session-staging.js'

export type HindsightAfterTurnInput = MemoryAfterTurnInput & {
  auth?: MemoryProviderResolvedAuth
  flushBuffer?: boolean
}

type PendingTurns = {
  turns: Map<string, HindsightRetainRequest>
  flushing?: Promise<void>
}

export class HindsightTurnOutbox {
  private readonly staging = new LocalSessionStagingBuffer()
  private readonly pending = new Map<string, PendingTurns>()

  async stageAndFlush(
    client: HindsightHttpClient,
    bankId: string,
    input: HindsightAfterTurnInput
  ): Promise<void> {
    const session = JSON.stringify([
      client.endpoint,
      bankId,
      input.ctx.projectKey,
      input.ctx.sessionId
    ])
    const stage = { botId: input.ctx.botId, sessionId: JSON.stringify([session, input.turnId]) }
    const shouldFlush =
      input.flushBuffer === true || (input.flushBuffer !== false && input.outcome !== 'in_progress')
    if (!shouldFlush) {
      this.staging.append(stage, input.messages)
      return
    }

    // Move completed turns into an outbox before any I/O. A retry reuses the original
    // operation_id and messages instead of appending the final delta a second time.
    const queue: PendingTurns = this.pending.get(session) ?? { turns: new Map() }
    if (!queue.turns.has(input.turnId)) {
      this.staging.append(stage, input.messages)
      const content = formatTurnMessages(this.staging.drain(stage))
      if (content) {
        queue.turns.set(
          input.turnId,
          buildAfterTurnRetain(input, content, input.auth?.adminConfig?.extractionMode)
        )
        this.pending.set(session, queue)
      }
    }
    if (queue.turns.size === 0) {
      return
    }
    if (!queue.flushing) {
      queue.flushing = (async () => {
        try {
          await client.ensureMemoryBank(bankId, `Orca Bot ${input.ctx.botId}`)
          for (const [turnId, payload] of queue.turns) {
            await client.retain(bankId, payload)
            queue.turns.delete(turnId)
          }
          this.pending.delete(session)
        } finally {
          delete queue.flushing
        }
      })()
    }
    await queue.flushing
  }
}
