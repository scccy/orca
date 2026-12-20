import type {
  MemoryScopeContext,
  MemorySessionMcpConfig
} from '../../../shared/memory-providers/memory-provider-schemas'
import type { RelayAdmission } from './bot-tool-relay-admission'
import type { ToolRelayKeep } from './bot-tool-relay-fronts'
import * as grants from './bot-tool-relay-grants'
import type { KeptRelayGrants } from './bot-tool-relay-kept-grants'
import {
  CREDENTIAL_ENDED,
  type MemoryScopeChannelConfirmation,
  type MemoryScopeChannelValidation,
  type MemoryScopeRelayStore
} from './bot-tool-relay-memory-store'

export type MemoryScopeGrantAnswer = {
  token: string
  mcpUrl: string
  expiresAt: number
  front?: string
}

export type MemoryScopeContextGrantInput = {
  owner: string
  providerId: string
  scopeCtx: MemoryScopeContext
  upstream: MemorySessionMcpConfig
  bindingInstanceId?: string
  sharedChannelIsolation?: boolean
  ttlMs?: number
  normalizeForAntigravity?: boolean
  keepFor?: ToolRelayKeep
  validate?: () => Promise<MemoryScopeContext | null>
  recheck?: () => Promise<MemoryScopeContext | null>
  channelId?: string
  validateChannel?: () => Promise<MemoryScopeChannelValidation>
  confirmChannel?: (ctx: MemoryScopeContext) => MemoryScopeChannelConfirmation
  onExpired?: () => void
}

export async function grantRelayMemoryScope(
  deps: {
    memoryScopes: MemoryScopeRelayStore
    listen: () => Promise<number>
    kept: KeptRelayGrants
  },
  input: MemoryScopeContextGrantInput
): Promise<MemoryScopeGrantAnswer> {
  const { token, expiresAt } = deps.memoryScopes.issue(input)
  const appOrigin = `http://127.0.0.1:${await deps.listen()}`
  const front = input.keepFor ? await deps.kept.fronts.current(input.keepFor) : null
  const origin = front?.origin ?? appOrigin
  return {
    token,
    mcpUrl: grants.relayMemoryToolUrl(
      origin,
      input.providerId,
      input.normalizeForAntigravity === true
    ),
    expiresAt,
    ...(front ? { front: front.daemonInstance } : {})
  }
}

export function revokeMemorySessionAccess(
  memoryScopes: MemoryScopeRelayStore,
  admission: RelayAdmission,
  sessionId: string
): void {
  memoryScopes.revokeSession(sessionId)
  const suffix = `\0${sessionId}`
  admission.abortWhere(
    (call) => call.credentialKey.startsWith('memory:') && call.credentialKey.endsWith(suffix),
    CREDENTIAL_ENDED
  )
}

export function revokeMemoryOwnerAccess(
  memoryScopes: MemoryScopeRelayStore,
  admission: RelayAdmission,
  botId: string
): void {
  memoryScopes.revokeOwner(botId)
  admission.abortWhere(
    (call) => call.botId === botId && call.credentialKey.startsWith('memory:'),
    CREDENTIAL_ENDED
  )
}

export function revokeMemoryChannelAccess(
  memoryScopes: MemoryScopeRelayStore,
  admission: RelayAdmission,
  channelId: string
): void {
  memoryScopes.revokeChannel(channelId)
  admission.abortWhere((call) => call.channelId === channelId, CREDENTIAL_ENDED)
}

export function revokeMemoryProviderAccess(
  memoryScopes: MemoryScopeRelayStore,
  admission: RelayAdmission,
  providerId: string
): void {
  memoryScopes.revokeProvider(providerId)
  const prefix = `memory:${providerId}\0`
  admission.abortWhere((call) => call.credentialKey.startsWith(prefix), CREDENTIAL_ENDED)
}
