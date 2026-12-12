import { createHash, randomUUID } from 'node:crypto'
import manifest from './orca-plugin.json' with { type: 'json' }

const descriptor = {
  ...manifest.contributes.memoryProviders[0],
  version: manifest.version,
  pluginId: manifest.id
}
const digest = (value) => createHash('sha256').update(value).digest('hex').slice(0, 32)
const userId = (botId) => `orca-${digest(botId)}`

function deny() {
  throw new Error('OpenViking 403: identity, resource or scope not permitted')
}

function scopes(ctx) {
  const home = `viking://user/${userId(ctx.botId)}/resources/orca`
  const rows = [
    ['botPrivate', 'Private', `${home}/private`],
    ...(ctx.projectKey
      ? [
          ['botProject', 'Bot project', `${home}/projects/${digest(ctx.projectKey)}`],
          ['projectShared', 'Shared project', `viking://resources/orca/${digest(ctx.projectKey)}`]
        ]
      : [])
  ]
  return rows.flatMap(([id, label, location]) => {
    const permission = ctx.permissions[id]
    if (permission !== 'rw' && permission !== 'ro') {
      return []
    }
    return [
      {
        id,
        label,
        location,
        permission: id === 'projectShared' ? 'ro' : permission,
        description: id === 'projectShared' ? 'Operator-managed, read-only' : 'Bot-owned resources'
      }
    ]
  })
}

function inside(root, uri) {
  if (typeof uri !== 'string') {
    return false
  }
  if (uri === root) {
    return true
  }
  if (!uri.startsWith(`${root}/`)) {
    return false
  }
  return uri
    .slice(root.length + 1)
    .split('/')
    .every((part) => /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(part))
}

// One principal per request. Only the provisioning/status path accepts admin credentials.
async function client(auth, botId) {
  const { endpoint, account } = auth?.adminConfig ?? {}
  const key = botId === undefined ? auth?.adminSecrets?.adminToken : auth?.botSecrets?.botKey
  if (!key || !endpoint || !account) {
    throw new Error('OpenViking identity not configured')
  }
  const url = new URL(endpoint)
  if (
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  ) {
    throw new Error('Expected HTTPS origin or loopback HTTP origin')
  }
  async function request(path, { uri, body, method, optional = false } = {}) {
    const target = new URL(path === 'health' ? '/health' : `/api/v1/${path}`, url)
    if (uri) {
      target.searchParams.set('uri', uri)
    }
    const response = await fetch(target, {
      method: method ?? (body ? 'POST' : 'GET'),
      headers: { 'X-API-Key': key, ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(4000)
    })
    if (response.status === 404 && optional) {
      return undefined
    }
    if (!response.ok) {
      throw new Error(`OpenViking ${path} HTTP ${response.status}`)
    }
    const data = await response.json()
    if (data.status !== 'ok') {
      throw new Error(`OpenViking operation failed: ${path}`)
    }
    return path === 'health' ? data : data.result
  }
  const identity = await request('health')
  if (
    identity.auth_mode !== 'api_key' ||
    identity.account_id !== account ||
    (botId === undefined
      ? identity.role !== 'admin'
      : identity.role !== 'user' || identity.user_id !== userId(botId))
  ) {
    deny()
  }
  return request
}

async function reader({ ctx, auth }) {
  if (!ctx?.botId) {
    deny()
  }
  const request = await client(auth, ctx.botId)
  const roots = scopes(ctx).filter(
    (r) => r.id !== 'projectShared' || auth.adminConfig.sharedTree === true
  )
  async function check(root, uri) {
    if (!root || !inside(root.location, uri)) {
      deny()
    }
    if (root.id === 'projectShared') {
      const stat = await request('fs/stat', { uri })
      if (stat?.access !== 'read') {
        deny()
      }
    }
  }
  return { request, roots, check }
}

async function writable(input, uri) {
  const { roots, request } = await reader(input)
  const root = roots.find((r) => r.id === (input.scope ?? 'botPrivate'))
  if (root?.permission !== 'rw') {
    deny()
  }
  if (uri !== undefined && (!inside(root.location, uri) || !uri.endsWith('.md'))) {
    deny()
  }
  return { request, root }
}

async function recall(input) {
  const { roots, check, request } = await reader(input)
  const limit = Math.min(input.maxItems ?? 6, 20)
  let budget = Math.min(input.maxChars ?? 6000, 32000)
  const results = await Promise.all(
    roots.map(async (root) => {
      await check(root, root.location)
      const result = await request('search/find', {
        body: { query: input.query, target_uri: root.location, level: [0, 1, 2], limit },
        optional: root.id !== 'projectShared'
      })
      return (result?.resources ?? []).map((item) => ({ root, item }))
    })
  )
  const hits = results
    .flat()
    .sort((a, b) => b.item.score - a.item.score)
    .slice(0, limit)
  const items = []
  let truncated = results.flat().length > limit
  for (const { root, item } of hits) {
    const { level, score } = item
    const uri = item.uri.replace(/\/(?:\.abstract\.md|\.overview\.md)?$/, '')
    if (![0, 1, 2].includes(level)) {
      continue
    }
    await check(root, uri)
    const text =
      level === 0 || (level === 2 && input.mode !== 'deep')
        ? item.abstract
        : await request(level === 1 ? 'content/overview' : 'content/read', { uri })
    if (typeof text !== 'string' || !text.trim()) {
      continue
    }
    const content = text.slice(0, budget)
    items.push({ uri, scope: root.id, content, score, metadata: { level } })
    budget -= content.length
    truncated ||= text.length > content.length || (!budget && items.length < hits.length)
    if (!budget) {
      break
    }
  }
  return { items, truncated }
}

export const provider = {
  descriptor,
  async getStatus(input) {
    const botId = input?.ctx?.botId
    if (
      !input?.auth?.adminConfig?.endpoint ||
      !(botId ? input.auth.botSecrets?.botKey : input.auth.adminSecrets?.adminToken)
    ) {
      return { ok: false, state: 'unconfigured', message: 'Configure API origin and matching key.' }
    }
    try {
      await client(input.auth, botId)
      return {
        ok: true,
        state: 'connected',
        message: 'Identity verified; project ACL checked on use.'
      }
    } catch {
      return {
        ok: false,
        state: 'error',
        message: 'OpenViking connection or identity check failed.'
      }
    }
  },
  async describeScopes(ctx) {
    return scopes(ctx)
  },
  async provisionBotKey(input) {
    const request = await client(input)
    const id = userId(input.botId)
    const account = input.adminConfig.account
    const result = await request(`admin/accounts/${encodeURIComponent(account)}/users`, {
      body: { user_id: id, role: 'user' }
    })
    if (result?.account_id !== account || result.user_id !== id || !result.user_key) {
      deny()
    }
    return { botSecrets: { botKey: result.user_key } }
  },
  recall,
  async beforeTurn(input) {
    if (input.mode === 'manual' || !input.userText.trim()) {
      return null
    }
    return recall({ ...input, query: input.userText })
  },
  async write(input) {
    const { root, request } = await writable(input, input.uri)
    const uri = input.uri ?? `${root.location}/${randomUUID()}.md`
    await request('content/write', {
      body: { uri, content: input.content, mode: 'replace', wait: false }
    })
    return { ok: true, uri, id: uri }
  },
  async afterTurn(input) {
    const scope = input.ctx.projectKey ? 'botProject' : 'botPrivate'
    if (input.ctx.permissions[scope] !== 'rw') {
      return
    }
    const content = input.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => `${m.role}: ${m.text}`)
      .join('\n')
    if (!content) {
      return
    }
    const root = scopes(input.ctx).find((r) => r.id === scope)
    const name = digest(JSON.stringify([input.ctx.sessionId, input.turnId]))
    await provider.write({
      ctx: input.ctx,
      auth: input.auth,
      scope,
      content,
      uri: `${root.location}/${name}.md`
    })
  },
  async forget(input) {
    const uri = input.queryOrUri
    if (!uri) {
      deny()
    }
    const { request } = await writable(input, uri)
    await request('fs', { method: 'DELETE', uri })
    return { ok: true, removedCount: 1 }
  },
  async browse(input) {
    const { roots, check, request } = await reader(input)
    if (!input.path) {
      return { entries: roots.map((r) => ({ path: r.location, name: r.label, kind: 'dir' })) }
    }
    const root = roots.find((r) => inside(r.location, input.path))
    await check(root, input.path)
    const result = await request('fs/ls', { uri: input.path })
    return {
      entries: result.flatMap((entry) => {
        const path = entry.uri?.replace(/\/$/, '')
        if (
          !inside(input.path, path) ||
          path === input.path ||
          entry.access === 'denied' ||
          (root.id === 'projectShared' && entry.access !== 'read')
        ) {
          return []
        }
        return [{ path, name: entry.name, kind: entry.isDir ? 'dir' : 'item' }]
      })
    }
  }
}

let registration
export default function activate(orca) {
  registration?.dispose()
  registration = orca.memoryProviders.register(provider)
}
export function deactivate() {
  registration?.dispose()
  registration = undefined
}
