import { randomUUID } from 'node:crypto'
import type {
  MemoryScopePermissions,
  MemorySessionMcpConfig
} from '../../shared/memory-providers/memory-provider-schemas'

export type WorkerTerminalMemoryChannelAuditEvent = 'created' | 'continued' | 'revoked'

export type WorkerTerminalMemoryChannelAuditEntry = {
  at: number
  event: WorkerTerminalMemoryChannelAuditEvent
  botId: string
  dispatchId: string | null
  sessionId: string | null
  fromDispatchId?: string
  fromSessionId?: string
  reason?: string
}

export type WorkerTerminalMemoryChannel = {
  id: string
  terminalHandle: string
  processIncarnation: string | null
  botId: string
  providerId: string
  upstream: MemorySessionMcpConfig
  ceiling: MemoryScopePermissions
  projectKey: string | null
  createdAt: number
  expiresAt: number
  active: boolean
  revokedReason?: string
  currentDispatchId: string | null
  currentSessionId: string | null
  audit: WorkerTerminalMemoryChannelAuditEntry[]
}

const PERMISSION_RANK: Record<'none' | 'ro' | 'rw', number> = { none: 0, ro: 1, rw: 2 }

export function intersectMemoryPermissions(
  live: MemoryScopePermissions,
  ceiling: MemoryScopePermissions
): MemoryScopePermissions {
  const lower = (a: 'none' | 'ro' | 'rw', b: 'none' | 'ro' | 'rw'): 'none' | 'ro' | 'rw' =>
    PERMISSION_RANK[a] <= PERMISSION_RANK[b] ? a : b
  return {
    botPrivate: lower(live.botPrivate, ceiling.botPrivate),
    botProject: lower(live.botProject, ceiling.botProject),
    projectShared: lower(live.projectShared, ceiling.projectShared),
    sessionScratch: lower(live.sessionScratch, ceiling.sessionScratch)
  }
}

/** Host-issued terminal-instance channel; dispatch changes re-authorize through live bindings. */
export class WorkerTerminalMemoryChannelRegistry {
  private readonly channels = new Map<string, WorkerTerminalMemoryChannel>()

  create(input: {
    terminalHandle: string
    processIncarnation: string | null
    botId: string
    providerId: string
    upstream: MemorySessionMcpConfig
    ceiling: MemoryScopePermissions
    projectKey: string | null
    dispatchId: string
    sessionId: string
    ttlMs: number
    now?: number
  }): WorkerTerminalMemoryChannel {
    const now = input.now ?? Date.now()
    const channel: WorkerTerminalMemoryChannel = {
      id: randomUUID(),
      terminalHandle: input.terminalHandle,
      processIncarnation: input.processIncarnation,
      botId: input.botId,
      providerId: input.providerId,
      upstream: input.upstream,
      ceiling: { ...input.ceiling },
      projectKey: input.projectKey,
      createdAt: now,
      expiresAt: now + input.ttlMs,
      active: true,
      currentDispatchId: input.dispatchId,
      currentSessionId: input.sessionId,
      audit: [
        {
          at: now,
          event: 'created',
          botId: input.botId,
          dispatchId: input.dispatchId,
          sessionId: input.sessionId
        }
      ]
    }
    this.channels.set(channel.id, channel)
    return channel
  }

  get(channelId: string): WorkerTerminalMemoryChannel | undefined {
    return this.channels.get(channelId)
  }

  findActiveByTerminal(terminalHandle: string): WorkerTerminalMemoryChannel | undefined {
    return [...this.channels.values()].find(
      (channel) => channel.active && channel.terminalHandle === terminalHandle
    )
  }

  listForTerminal(terminalHandle: string): WorkerTerminalMemoryChannel[] {
    return [...this.channels.values()].filter(
      (channel) => channel.terminalHandle === terminalHandle
    )
  }

  activate(
    channelId: string,
    processIncarnation: string | null,
    handledTerminalHandle?: string
  ): WorkerTerminalMemoryChannel | undefined {
    const channel = this.channels.get(channelId)
    if (!channel?.active || !processIncarnation) {
      return channel
    }
    channel.processIncarnation = processIncarnation
    if (handledTerminalHandle && handledTerminalHandle !== channel.terminalHandle) {
      channel.terminalHandle = handledTerminalHandle
    }
    return channel
  }

  recordContinuation(
    channelId: string,
    input: { dispatchId: string; sessionId: string; botId: string; now?: number }
  ): WorkerTerminalMemoryChannel | undefined {
    const channel = this.channels.get(channelId)
    if (!channel?.active) {
      return channel
    }
    const fromDispatchId = channel.currentDispatchId ?? undefined
    const fromSessionId = channel.currentSessionId ?? undefined
    channel.currentDispatchId = input.dispatchId
    channel.currentSessionId = input.sessionId
    channel.audit.push({
      at: input.now ?? Date.now(),
      event: 'continued',
      botId: input.botId,
      dispatchId: input.dispatchId,
      sessionId: input.sessionId,
      ...(fromDispatchId && fromDispatchId !== input.dispatchId ? { fromDispatchId } : {}),
      ...(fromSessionId && fromSessionId !== input.sessionId ? { fromSessionId } : {})
    })
    return channel
  }

  revoke(channelId: string, reason: string): WorkerTerminalMemoryChannel | undefined {
    const channel = this.channels.get(channelId)
    if (channel?.active) {
      channel.active = false
      channel.revokedReason = reason
      channel.audit.push({
        at: Date.now(),
        event: 'revoked',
        botId: channel.botId,
        dispatchId: channel.currentDispatchId,
        sessionId: channel.currentSessionId,
        reason
      })
    }
    return channel
  }

  revokeTerminal(terminalHandle: string, reason: string): WorkerTerminalMemoryChannel[] {
    return this.revokeWhere((channel) => channel.terminalHandle === terminalHandle, reason)
  }

  revokeSession(sessionId: string, reason: string): WorkerTerminalMemoryChannel[] {
    return this.revokeWhere((channel) => channel.currentSessionId === sessionId, reason)
  }

  revokeBot(botId: string, reason: string): WorkerTerminalMemoryChannel[] {
    return this.revokeWhere((channel) => channel.botId === botId, reason)
  }

  revokeProvider(providerId: string, reason: string): WorkerTerminalMemoryChannel[] {
    return this.revokeWhere((channel) => channel.providerId === providerId, reason)
  }

  listActive(): WorkerTerminalMemoryChannel[] {
    return [...this.channels.values()].filter((channel) => channel.active)
  }

  clear(): void {
    this.channels.clear()
  }

  private revokeWhere(
    matches: (channel: WorkerTerminalMemoryChannel) => boolean,
    reason: string
  ): WorkerTerminalMemoryChannel[] {
    const revoked: WorkerTerminalMemoryChannel[] = []
    for (const channel of this.channels.values()) {
      if (channel.active && matches(channel)) {
        channel.active = false
        channel.revokedReason = reason
        channel.audit.push({
          at: Date.now(),
          event: 'revoked',
          botId: channel.botId,
          dispatchId: channel.currentDispatchId,
          sessionId: channel.currentSessionId,
          reason
        })
        revoked.push(channel)
      }
    }
    return revoked
  }
}
