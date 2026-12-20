import { createHash, randomBytes } from 'node:crypto'
import type {
  MemoryScopeContext,
  MemorySessionMcpConfig
} from '../../../shared/memory-providers/memory-provider-schemas'

export const DEFAULT_MEMORY_SCOPE_TTL_MS = 12 * 60 * 60_000
/** Why a call was aborted: the agent hung up, or the tool, its sign-in or the bot went. */
export const AGENT_LEFT = Symbol('agent left')
export const CREDENTIAL_ENDED = Symbol('credential ended')
export const SESSION_ENDED = 'This tool’s session ended. Start a new one.'

const hashMemoryToken = (token: string): string => createHash('sha256').update(token).digest('hex')

export type MemoryScopeChannelValidation = MemoryScopeContext | 'pending' | 'stale' | null
export type MemoryScopeChannelConfirmation = 'ok' | 'pending' | 'stale' | null

export type MemoryScopeRelayGrant = {
  owner: string
  providerId: string
  scopeCtx: MemoryScopeContext
  upstream: MemorySessionMcpConfig
  expiresAt: number
  bindingInstanceId?: string
  sharedChannelIsolation?: boolean
  validate?: () => Promise<MemoryScopeContext | null>
  recheck?: () => Promise<MemoryScopeContext | null>
  channelId?: string
  validateChannel?: () => Promise<MemoryScopeChannelValidation>
  confirmChannel?: (ctx: MemoryScopeContext) => MemoryScopeChannelConfirmation
  onExpired?: () => void
}

export class MemoryScopeRelayStore {
  private readonly grants = new Map<string, MemoryScopeRelayGrant>()

  issue(input: {
    owner: string
    providerId: string
    scopeCtx: MemoryScopeContext
    upstream: MemorySessionMcpConfig
    bindingInstanceId?: string
    sharedChannelIsolation?: boolean
    ttlMs?: number
    validate?: () => Promise<MemoryScopeContext | null>
    recheck?: () => Promise<MemoryScopeContext | null>
    channelId?: string
    validateChannel?: () => Promise<MemoryScopeChannelValidation>
    confirmChannel?: (ctx: MemoryScopeContext) => MemoryScopeChannelConfirmation
    onExpired?: () => void
  }): { token: string; expiresAt: number } {
    const now = Date.now()
    for (const [hash, existing] of this.grants) {
      if (existing.expiresAt <= now) {
        this.grants.delete(hash)
        existing.onExpired?.()
      }
    }
    const token = randomBytes(32).toString('base64url')
    const expiresAt = now + (input.ttlMs ?? DEFAULT_MEMORY_SCOPE_TTL_MS)
    this.grants.set(hashMemoryToken(token), {
      owner: input.owner,
      providerId: input.providerId,
      scopeCtx: input.scopeCtx,
      upstream: input.upstream,
      expiresAt,
      ...(input.bindingInstanceId ? { bindingInstanceId: input.bindingInstanceId } : {}),
      ...(input.sharedChannelIsolation ? { sharedChannelIsolation: true } : {}),
      ...(input.validate ? { validate: input.validate } : {}),
      ...(input.recheck ? { recheck: input.recheck } : {}),
      ...(input.channelId ? { channelId: input.channelId } : {}),
      ...(input.validateChannel ? { validateChannel: input.validateChannel } : {}),
      ...(input.confirmChannel ? { confirmChannel: input.confirmChannel } : {}),
      ...(input.onExpired ? { onExpired: input.onExpired } : {})
    })
    return { token, expiresAt }
  }

  resolve(token: string): MemoryScopeRelayGrant | null {
    const hash = hashMemoryToken(token)
    const grant = this.grants.get(hash)
    if (!grant) {
      return null
    }
    if (grant.expiresAt <= Date.now()) {
      this.grants.delete(hash)
      grant.onExpired?.()
      return null
    }
    return grant
  }

  revokeToken(token: string): void {
    this.grants.delete(hashMemoryToken(token))
  }

  revokeOwner(botId: string): void {
    for (const [hash, grant] of this.grants) {
      if (grant.owner === botId) {
        this.grants.delete(hash)
      }
    }
  }

  revokeSession(sessionId: string): void {
    for (const [hash, grant] of this.grants) {
      if (!grant.channelId && grant.scopeCtx.sessionId === sessionId) {
        this.grants.delete(hash)
      }
    }
  }

  revokeChannel(channelId: string): void {
    for (const [hash, grant] of this.grants) {
      if (grant.channelId === channelId) {
        this.grants.delete(hash)
      }
    }
  }

  revokeProvider(providerId: string): void {
    for (const [hash, grant] of this.grants) {
      if (grant.providerId === providerId) {
        this.grants.delete(hash)
      }
    }
  }

  clear(): void {
    this.grants.clear()
  }
}
