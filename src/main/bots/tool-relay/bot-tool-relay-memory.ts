import type { IncomingMessage, ServerResponse } from 'node:http'
import { isDeepStrictEqual } from 'node:util'
import { isRestrictedMemoryChat } from '../../../shared/memory-providers/memory-chat-scope'
import type { RelayAdmission, RelayCall } from './bot-tool-relay-admission'
import type { RelayMemoryPath } from './bot-tool-relay-grants'
import { authorizeMcpBody } from './bot-tool-relay-memory-authorize'
import {
  AGENT_LEFT,
  CREDENTIAL_ENDED,
  SESSION_ENDED,
  type MemoryScopeRelayGrant,
  type MemoryScopeRelayStore
} from './bot-tool-relay-memory-store'
import { readBody, RelayRefusal } from './bot-tool-relay-requests'
import { streamRelayUpstreamResponse } from './bot-tool-relay-tools-list-response'
import * as upstreamClient from './bot-tool-relay-upstream'

export {
  AGENT_LEFT,
  CREDENTIAL_ENDED,
  DEFAULT_MEMORY_SCOPE_TTL_MS,
  MemoryScopeRelayStore,
  SESSION_ENDED,
  type MemoryScopeRelayGrant
} from './bot-tool-relay-memory-store'

function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u0080-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

export function trustedIdentityHeaders(
  ctx: MemoryScopeRelayGrant['scopeCtx']
): Record<string, string> {
  return {
    'x-orca-memory-bot-id': ctx.botId,
    'x-orca-memory-session-id': ctx.sessionId,
    'x-orca-memory-session-role': ctx.sessionRole,
    ...(ctx.projectKey ? { 'x-orca-memory-project-key': ctx.projectKey } : {}),
    ...(ctx.worktreeId ? { 'x-orca-memory-worktree-id': encodeURIComponent(ctx.worktreeId) } : {}),
    ...(ctx.isMainWorktree !== undefined
      ? { 'x-orca-memory-is-main-worktree': ctx.isMainWorktree ? 'true' : 'false' }
      : {}),
    ...(ctx.branch ? { 'x-orca-memory-branch': encodeURIComponent(ctx.branch) } : {}),
    ...(ctx.runId ? { 'x-orca-memory-run-id': encodeURIComponent(ctx.runId) } : {}),
    ...(ctx.dispatchId ? { 'x-orca-memory-dispatch-id': encodeURIComponent(ctx.dispatchId) } : {}),
    ...(ctx.caller
      ? {
          'x-orca-memory-caller-kind': ctx.caller.kind,
          'x-orca-memory-caller-id': encodeURIComponent(ctx.caller.id)
        }
      : {}),
    ...(ctx.chatVisibility ? { 'x-orca-memory-chat-visibility': ctx.chatVisibility } : {}),
    ...(ctx.isSharedChannel !== undefined
      ? { 'x-orca-memory-is-shared-channel': ctx.isSharedChannel ? 'true' : 'false' }
      : {}),
    ...(ctx.externalWorkspaceId
      ? { 'x-orca-memory-external-workspace-id': encodeURIComponent(ctx.externalWorkspaceId) }
      : {}),
    ...(ctx.externalChannelId
      ? { 'x-orca-memory-external-channel-id': encodeURIComponent(ctx.externalChannelId) }
      : {}),
    ...(ctx.requesterId
      ? { 'x-orca-memory-requester-id': encodeURIComponent(ctx.requesterId) }
      : {}),
    ...(ctx.isOwnerRequester !== undefined
      ? { 'x-orca-memory-is-owner-requester': ctx.isOwnerRequester ? 'true' : 'false' }
      : {})
  }
}

export function assertNoClientIdentityOverride(
  req: IncomingMessage,
  providerId: string,
  ctx: MemoryScopeRelayGrant['scopeCtx']
): void {
  const expected: Record<string, string> = {
    ...trustedIdentityHeaders(ctx),
    'x-orca-memory-provider': providerId,
    'x-orca-memory-scope': asciiJson(ctx)
  }
  const override = Object.entries(req.headers).find(([name, rawValue]) => {
    if (!name.toLowerCase().startsWith('x-orca-memory-')) {
      return false
    }
    const value = Array.isArray(rawValue) ? rawValue.join(', ') : (rawValue ?? '')
    if (name === 'x-orca-memory-scope') {
      try {
        return !isDeepStrictEqual(JSON.parse(value), ctx)
      } catch {
        return true
      }
    }
    return expected[name] !== value
  })
  if (override) {
    throw new RelayRefusal(403, 'Memory tool call cannot override trusted Orca memory identity.')
  }
}

export async function handleMemoryScopeRequest(deps: {
  req: IncomingMessage
  res: ServerResponse
  match: RelayMemoryPath
  store: MemoryScopeRelayStore
  admission: RelayAdmission
  fetchUpstream: upstreamClient.RelayFetch
}): Promise<void> {
  const { req, res, match, store, admission, fetchUpstream } = deps
  const method = req.method ?? ''
  if (!['POST', 'GET', 'DELETE'].includes(method)) {
    throw new RelayRefusal(405, 'Method not allowed.')
  }
  const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1]
  const scopeGrant = bearer ? store.resolve(bearer) : null
  if (!scopeGrant) {
    throw new RelayRefusal(401, 'This memory tool needs a valid Orca memory scope token.')
  }
  if (scopeGrant.providerId !== match.providerId) {
    throw new RelayRefusal(403, 'Memory scope token does not match this provider.')
  }
  if (scopeGrant.upstream.transport !== 'http' || !scopeGrant.upstream.url) {
    throw new RelayRefusal(502, 'Memory MCP upstream transport is unavailable.')
  }
  const upstreamUrl = scopeGrant.upstream.url
  const liveScopeCtx = scopeGrant.validateChannel
    ? await scopeGrant.validateChannel()
    : scopeGrant.validate
      ? await scopeGrant.validate()
      : scopeGrant.scopeCtx
  if (liveScopeCtx === 'pending') {
    throw new RelayRefusal(403, 'Memory scope is waiting for an active worker dispatch.')
  }
  if (liveScopeCtx === 'stale') {
    throw new RelayRefusal(401, 'Memory scope authorization is no longer valid.')
  }
  if (!liveScopeCtx) {
    if (bearer) {
      store.revokeToken(bearer)
    }
    throw new RelayRefusal(401, 'Memory scope authorization is no longer valid.')
  }
  if (liveScopeCtx.botId !== scopeGrant.owner) {
    if (bearer) {
      store.revokeToken(bearer)
    }
    throw new RelayRefusal(403, 'Memory scope identity is no longer valid.')
  }
  if (isRestrictedMemoryChat(liveScopeCtx) && scopeGrant.sharedChannelIsolation !== true) {
    if (bearer) {
      store.revokeToken(bearer)
    }
    throw new RelayRefusal(
      403,
      'Memory tool call is not allowed for a shared-channel scope without provider isolation support.'
    )
  }
  const currentGrant = bearer ? store.resolve(bearer) : null
  if (!currentGrant || currentGrant !== scopeGrant) {
    if (bearer) {
      store.revokeToken(bearer)
    }
    throw new RelayRefusal(401, 'Memory scope authorization is no longer valid.')
  }
  const liveGrant: MemoryScopeRelayGrant = { ...scopeGrant, scopeCtx: liveScopeCtx }
  assertNoClientIdentityOverride(req, liveGrant.providerId, liveGrant.scopeCtx)
  const confirmChannel = (): void => {
    if (!liveGrant.confirmChannel) {
      return
    }
    const confirmed = liveGrant.confirmChannel(liveGrant.scopeCtx)
    if (confirmed === 'ok') {
      return
    }
    if (confirmed === 'pending') {
      throw new RelayRefusal(403, 'Memory scope is waiting for an active worker dispatch.')
    }
    if (confirmed === 'stale') {
      throw new RelayRefusal(401, 'Memory scope authorization is no longer valid.')
    }
    if (bearer) {
      store.revokeToken(bearer)
    }
    throw new RelayRefusal(401, 'Memory scope authorization is no longer valid.')
  }
  confirmChannel()
  const call: RelayCall | null = admission.admit(
    liveGrant.owner,
    method,
    `memory:${liveGrant.providerId}\0${liveGrant.scopeCtx.sessionId}`,
    true,
    false,
    liveGrant.channelId
  )
  if (!call) {
    throw new RelayRefusal(429, 'Too many memory tool calls at once.')
  }
  res.on('close', () => {
    if (!res.writableFinished) {
      call.abort.abort(AGENT_LEFT)
    }
  })
  try {
    const body = method === 'POST' ? await readBody(req) : undefined
    if (call.abort.signal.aborted) {
      throw new Error('Memory tool call aborted.')
    }
    const lateGrant = bearer ? store.resolve(bearer) : null
    if (!lateGrant || lateGrant !== scopeGrant) {
      if (bearer) {
        store.revokeToken(bearer)
      }
      throw new RelayRefusal(401, 'Memory scope authorization is no longer valid.')
    }
    confirmChannel()
    if (liveGrant.recheck) {
      const rechecked = await liveGrant.recheck()
      if (!rechecked || rechecked.botId !== scopeGrant.owner) {
        if (bearer) {
          store.revokeToken(bearer)
        }
        throw new RelayRefusal(401, 'Memory scope authorization is no longer valid.')
      }
      liveGrant.scopeCtx = rechecked
      if (isRestrictedMemoryChat(liveGrant.scopeCtx) && liveGrant.sharedChannelIsolation !== true) {
        if (bearer) {
          store.revokeToken(bearer)
        }
        throw new RelayRefusal(
          403,
          'Memory tool call is not allowed for a shared-channel scope without provider isolation support.'
        )
      }
    }
    if (body) {
      authorizeMcpBody(body, liveGrant.scopeCtx, liveGrant.upstream.toolOperations, {
        sharedChannelIsolation: liveGrant.sharedChannelIsolation === true
      })
    }
    const identityHeaders = trustedIdentityHeaders(liveGrant.scopeCtx)
    const scopeHeaders: Record<string, string> = {
      ...liveGrant.upstream.headers,
      'x-orca-memory-provider': liveGrant.providerId,
      ...identityHeaders,
      'x-orca-memory-scope': asciiJson(liveGrant.scopeCtx)
    }
    const upstream = await upstreamClient.sendUpstream(
      fetchUpstream,
      req,
      {
        kind: 'ready',
        url: upstreamUrl,
        headers: scopeHeaders,
        session: liveGrant.scopeCtx.sessionId
      },
      body,
      call.abort.signal
    )
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel()
      throw new RelayRefusal(502, 'Memory server redirected; refusing to forward credentials.')
    }
    await streamRelayUpstreamResponse(
      req,
      res,
      upstream,
      body,
      match.normalizeForAntigravity,
      call.abort.signal
    )
  } catch (error) {
    const reason: unknown = call.abort.signal.aborted ? call.abort.signal.reason : null
    if (reason === AGENT_LEFT || res.headersSent) {
      res.destroy()
      return
    }
    if (reason === CREDENTIAL_ENDED) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: SESSION_ENDED }))
      return
    }
    throw error
  } finally {
    admission.release(call)
  }
}
