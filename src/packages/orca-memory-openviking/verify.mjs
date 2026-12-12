import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import activate, { deactivate } from './worker.mjs'

test('worker activates; scoped USER writes, recalls and deletes independently of ADMIN', async (t) => {
  let provider
  activate({
    memoryProviders: {
      register(value) {
        provider = value
        return {
          dispose() {
            provider = undefined
          }
        }
      }
    }
  })
  t.after(deactivate)
  assert.equal(provider.descriptor.id, 'openviking')
  const calls = []
  const identities = new Map([['provision', { role: 'admin', user_id: 'operator' }]])
  const store = new Map()
  let access = 'read'
  let rejected = false
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
    }
    const body = raw ? JSON.parse(raw) : {}
    const url = new URL(req.url, 'http://localhost')
    const path = url.pathname
    const uri = body.uri ?? url.searchParams.get('uri')
    const token = req.headers['x-api-key']
    calls.push({ path, token, body, uri })
    res.setHeader('content-type', 'application/json')
    const ok = (result) => res.end(JSON.stringify({ status: 'ok', result }))
    if (path === '/health') {
      return res.end(
        JSON.stringify({
          status: 'ok',
          auth_mode: 'api_key',
          account_id: 'acme',
          ...identities.get(token)
        })
      )
    }
    if (path === '/api/v1/admin/accounts/acme/users' && token === 'provision') {
      const user_key = `test-${identities.size}`
      identities.set(user_key, body)
      return ok({ account_id: 'acme', user_id: body.user_id, user_key })
    }
    if (token === 'provision' || rejected) {
      res.writeHead(403)
      return res.end()
    }
    if (path === '/api/v1/content/write') {
      store.set(uri, body.content)
      return ok({ uri })
    }
    if (path === '/api/v1/fs' && req.method === 'DELETE') {
      store.delete(uri)
      return ok({})
    }
    if (path === '/api/v1/fs/stat') {
      return ok({ access })
    }
    if (path === '/api/v1/fs/ls') {
      return ok([{ name: 'guide.md', uri: `${uri}/guide.md`, isDir: false, access }])
    }
    if (path === '/api/v1/search/find') {
      const base = body.target_uri
      return ok({
        resources: base.startsWith('viking://resources/')
          ? [
              { level: 0, uri: `${base}/.abstract.md`, abstract: 'brief', score: 1 },
              { level: 1, uri: `${base}/.overview.md`, score: 0.9 },
              { level: 2, uri: `${base}/guide.md`, abstract: 'short', score: 0.8 }
            ]
          : []
      })
    }
    if (path === '/api/v1/content/overview') {
      return ok('overview')
    }
    if (path === '/api/v1/content/read') {
      return ok('details')
    }
    res.writeHead(404)
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const adminConfig = {
    account: 'acme',
    endpoint: `http://127.0.0.1:${server.address().port}`,
    sharedTree: true
  }
  const adminSecrets = { adminToken: 'provision' }
  const ctx = {
    botId: 'A',
    projectKey: 'same',
    sessionId: 'session',
    permissions: { botPrivate: 'rw', botProject: 'rw', projectShared: 'rw' }
  }
  const auth = {
    adminConfig,
    adminSecrets,
    ...(await provider.provisionBotKey({ botId: 'A', adminConfig, adminSecrets }))
  }
  const input = { ctx, auth, content: 'remember' }
  const other = { ...ctx, botId: 'B' }
  const otherAuth = {
    ...auth,
    ...(await provider.provisionBotKey({ botId: 'B', adminConfig, adminSecrets }))
  }
  const [personal, project, shared] = await provider.describeScopes(ctx)
  const [bPersonal, , bShared] = await provider.describeScopes(other)
  assert.notEqual(personal.location, bPersonal.location)
  assert.equal(shared.location, bShared.location)
  assert.equal(shared.permission, 'ro')
  const saved = await provider.write(input)
  assert.equal(store.get(saved.uri), 'remember')
  await assert.rejects(provider.write({ ...input, ctx: other }), /403/)
  await assert.rejects(
    provider.write({ ...input, ctx: other, auth: otherAuth, uri: saved.uri }),
    /403/
  )
  await assert.rejects(
    provider.write({ ...input, auth: { adminConfig, adminSecrets } }),
    /not configured/
  )
  await assert.rejects(provider.write({ ...input, scope: 'projectShared' }), /403/)
  await assert.rejects(
    provider.forget({ ...input, queryOrUri: `${personal.location}/../other.md` }),
    /403/
  )
  await assert.rejects(provider.browse({ ...input, path: bPersonal.location }), /403/)
  await assert.rejects(
    provider.write({ ...input, ctx: { ...ctx, permissions: { botPrivate: 'ro' } } }),
    /403/
  )
  await provider.afterTurn({
    ...input,
    turnId: 'turn',
    messages: [{ role: 'user', text: 'delta' }]
  })
  assert.ok([...store.keys()].some((uri) => uri.startsWith(`${project.location}/`)))
  const list = await provider.browse({ ...input, path: shared.location })
  assert.equal(list.entries[0].path, `${shared.location}/guide.md`)
  const recall = await provider.beforeTurn({ ...input, userText: 'guide', mode: 'deep' })
  assert.deepEqual(
    recall.items.map((i) => i.content),
    ['brief', 'overview', 'details']
  )
  assert.deepEqual(calls.find((c) => c.path.endsWith('/find')).body.level, [0, 1, 2])
  const compact = await provider.recall({ ...input, query: 'guide', maxChars: 6 })
  assert.equal(compact.items.map((i) => i.content).join(''), 'briefo')
  assert.equal(compact.truncated, true)
  await provider.forget({ ...input, queryOrUri: saved.uri })
  assert.equal(store.has(saved.uri), false)
  access = 'manage'
  await assert.rejects(provider.recall({ ...input, query: 'guide' }), /403/)
  rejected = true
  await assert.rejects(provider.write(input), /HTTP 403/)
  assert.ok(
    calls.every(
      (c) => c.token !== 'provision' || c.path === '/health' || c.path.includes('/admin/')
    )
  )
})
