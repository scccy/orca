import type { IncomingMessage, ServerResponse } from 'node:http'
import type { BoundedMap } from '../../../shared/collections/bounded-map'
import type * as credentials from '../tool-oauth/bot-tool-credential-source'
import type { RelayFolders } from './bot-tool-relay-grants'
import { header, readBody, RelayRefusal } from './bot-tool-relay-requests'
import * as answers from './bot-tool-relay-sign-in-answer'
import { streamRelayUpstreamResponse } from './bot-tool-relay-tools-list-response'
import * as upstreamClient from './bot-tool-relay-upstream'

const SESSION_ENDED = 'This tool’s session ended. Start a new one.'

export type ForwardedToolRequest = {
  owner: string
  scope: keyof RelayFolders
  folder: string
  credentialId: string
  normalizeForAntigravity: boolean
}

export async function forwardBotToolRequest(deps: {
  req: IncomingMessage
  res: ServerResponse
  forwarded: ForwardedToolRequest
  signal: AbortSignal
  source: credentials.BotToolCredentialSource
  fetchUpstream: upstreamClient.RelayFetch
  sessions: BoundedMap<string, string>
  problems: BoundedMap<string, string>
}): Promise<void> {
  const { req, res, forwarded, signal, source, fetchUpstream, sessions, problems } = deps
  const { owner, scope, folder, credentialId, normalizeForAntigravity } = forwarded
  const body = req.method === 'POST' ? await readBody(req) : undefined
  const key = `${folder}\0${credentialId}`
  const ask = async (rejected?: string): Promise<credentials.BotToolCredentialAnswer> => {
    const next = await source({
      host: 'local' as const,
      folder,
      credentialId,
      signal,
      ...(rejected === undefined ? {} : { rejected })
    }).catch(() => ({ kind: 'unavailable' as const }))
    signal.throwIfAborted()
    return next
  }
  const sessionId = header(req, 'mcp-session-id')
  let answer = await ask()
  let upstream: Response
  for (let tries = 1; ; tries += 1) {
    if (answer.kind !== 'ready') {
      if (answer.kind === 'sign-in-needed') {
        answers.answerSignInNeeded(req, res, body)
        return
      }
      if (answer.kind === 'unavailable') {
        answers.answerUnavailable(req, res, body)
        return
      }
      answers.answerToolGone(req, res, body, scope, answer.kind)
      return
    }
    if (sessionId) {
      const known = sessions.get(`${key}\0${sessionId}`)
      // Saved headers adopt an unknown session; a sign-in never does, so ended sessions can't return.
      if (known === undefined ? answer.bearer !== undefined : known !== answer.session) {
        throw new RelayRefusal(404, SESSION_ENDED)
      }
    }
    upstream = await upstreamClient.sendUpstream(fetchUpstream, req, answer, body, signal)
    // Only Orca's own sign-in can renew a refused token; saved headers are passed on as refused.
    if (upstream.status !== 401 || answer.bearer === undefined) {
      break
    }
    await upstream.body?.cancel()
    if (tries === 2) {
      // A token fresh from the app was refused too: only a new sign-in helps.
      answers.answerSignInNeeded(req, res, body)
      return
    }
    answer = await ask(answer.bearer)
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel()
    throw new RelayRefusal(
      502,
      'The tool’s server redirected; Orca won’t send its saved values elsewhere.'
    )
  }
  if (upstream.status === 401 || upstream.status === 403) {
    problems.set(key, upstreamClient.refusalProblem(upstream, answer))
    console.warn(`[bot-tool-relay] ${owner} ${credentialId} ${req.method} ${upstream.status}`)
  } else if (upstream.ok) {
    problems.delete(key)
  }
  const returned = upstream.headers.get('mcp-session-id')
  if (returned) {
    sessions.set(`${key}\0${returned}`, answer.session)
  }
  if (req.method === 'DELETE' && sessionId && upstream.ok) {
    sessions.delete(`${key}\0${sessionId}`)
  }
  await streamRelayUpstreamResponse(req, res, upstream, body, normalizeForAntigravity, signal)
}
