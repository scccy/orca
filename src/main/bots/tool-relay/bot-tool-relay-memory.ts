import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type {
  MemoryScopeContext,
  MemorySessionMcpConfig
} from '../../../shared/memory-providers/memory-provider-schemas'
import type { RelayAdmission, RelayCall } from './bot-tool-relay-admission'
import type { RelayMemoryPath } from './bot-tool-relay-grants'
import { readBody, RelayRefusal } from './bot-tool-relay-requests'
import { streamRelayUpstreamResponse } from './bot-tool-relay-tools-list-response'
import * as upstreamClient from './bot-tool-relay-upstream'

const DEFAULT_MEMORY_SCOPE_TTL_MS = 12 * 60 * 60_000
const AGENT_LEFT = Symbol('agent left')

const hashMemoryToken = (token: string): string => createHash('sha256').update(token).digest('hex')

export type MemoryScopeRelayGrant = {
  owner: string
  providerId: string
  scopeCtx: MemoryScopeContext
  upstream: MemorySessionMcpConfig
  expiresAt: number
}

export class MemoryScopeRelayStore {
  private readonly grants = new Map<string, MemoryScopeRelayGrant>()

  issue(input: {
    owner: string
    providerId: string
    scopeCtx: MemoryScopeContext
    upstream: MemorySessionMcpConfig
    ttlMs?: number
  }): { token: string; expiresAt: number } {
    const now = Date.now()
    for (const [hash, existing] of this.grants) {
      if (existing.expiresAt <= now) {
        this.grants.delete(hash)
      }
    }
    const token = randomBytes(32).toString('base64url')
    const expiresAt = now + (input.ttlMs ?? DEFAULT_MEMORY_SCOPE_TTL_MS)
    this.grants.set(hashMemoryToken(token), {
      owner: input.owner,
      providerId: input.providerId,
      scopeCtx: input.scopeCtx,
      upstream: input.upstream,
      expiresAt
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

  clear(): void {
    this.grants.clear()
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
  const call: RelayCall | null = admission.admit(
    scopeGrant.owner,
    method,
    `memory:${scopeGrant.providerId}\0${scopeGrant.scopeCtx.sessionId}`,
    true,
    false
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
    const scopeHeaders: Record<string, string> = {
      ...scopeGrant.upstream.headers,
      'x-orca-memory-provider': scopeGrant.providerId,
      'x-orca-memory-bot-id': scopeGrant.scopeCtx.botId,
      'x-orca-memory-session-id': scopeGrant.scopeCtx.sessionId,
      'x-orca-memory-session-role': scopeGrant.scopeCtx.sessionRole,
      ...(scopeGrant.scopeCtx.projectKey
        ? { 'x-orca-memory-project-key': scopeGrant.scopeCtx.projectKey }
        : {}),
      'x-orca-memory-scope': JSON.stringify(scopeGrant.scopeCtx)
    }
    const upstream = await upstreamClient.sendUpstream(
      fetchUpstream,
      req,
      {
        kind: 'ready',
        url: scopeGrant.upstream.url,
        headers: scopeHeaders,
        session: scopeGrant.scopeCtx.sessionId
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
  } finally {
    admission.release(call)
  }
}
