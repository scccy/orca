import { expect, it } from 'vitest'
import {
  MemorySessionMcpConfigSchema,
  type MemoryScopeContext
} from '../../shared/memory-providers/memory-provider-schemas'
import { bindT02Structured, seedT02Dispatches } from './worker-memory-s08-fixtures'
import { mcpCall } from './worker-memory-test-support'
import {
  FIVE_TOOL_OPERATIONS,
  EXTRA_TOOLS,
  bearer,
  rawMcp,
  urlServer,
  type HarnessFactory
} from './worker-memory-s08-mcp-contract.test-fixture'

export function registerMcpTransportCases(harness: HarnessFactory): void {
  it('S08/T02-AC03 relays a loopback upstream bearer distinct from the host grant for initialize, tools/list and the private five-tool scope without exposing or letting a client override plugin credentials', async () => {
    const allowedUpstream = new Set<string>()
    const value = await harness({
      toolOperations: FIVE_TOOL_OPERATIONS,
      extraTools: EXTRA_TOOLS,
      authorizeUpstream: (authorization) => allowedUpstream.has(authorization)
    })
    const credentialBySession = new Map<string, string>()
    const configsBySession = new Map<string, { ctx: MemoryScopeContext; config: unknown }[]>()
    let credentialSequence = 0
    const originalGetConfig = value.provider.getSessionMcpConfig
    if (!originalGetConfig) {
      throw new Error('Fake provider has no session MCP config')
    }
    value.provider.getSessionMcpConfig = async (ctx, auth) => {
      const config = await originalGetConfig(ctx, auth)
      if (!config) {
        return config
      }
      let returned = config
      if (ctx.sessionId === 's08-mcp-missing-upstream') {
        const { authorization: _dropped, ...headers } = config.headers ?? {}
        returned = { ...config, headers }
      } else {
        let credential = credentialBySession.get(ctx.sessionId)
        if (!credential) {
          credentialSequence += 1
          credential = `synthetic-loopback-${credentialSequence}-${ctx.sessionId}`
          credentialBySession.set(ctx.sessionId, credential)
          allowedUpstream.add(`Bearer ${credential}`)
        }
        returned = {
          ...config,
          headers: { ...config.headers, authorization: `Bearer ${credential}` }
        }
      }
      configsBySession.set(ctx.sessionId, [
        ...(configsBySession.get(ctx.sessionId) ?? []),
        { ctx, config: returned }
      ])
      return returned
    }
    seedT02Dispatches(value)
    const toolsA = await bindT02Structured(value, 's08-mcp-contract-a', 't02-d1')
    const toolsB = await bindT02Structured(value, 's08-mcp-contract-b', 't02-d2')
    const toolsMissing = await bindT02Structured(value, 's08-mcp-missing-upstream', 't02-d3')
    const serverA = urlServer(toolsA, 'memory-fake-mem')
    const serverB = urlServer(toolsB, 'memory-fake-mem')
    const authA = bearer(toolsA, serverA)
    const authB = bearer(toolsB, serverB)
    expect(serverA.transport).toBe('http')
    expect(serverA.name).toBe('memory-fake-mem')
    expect(serverA.url).toContain('/memory-mcp/fake-mem/mcp')
    expect(authA).toMatch(/^Bearer \S+$/)
    expect(authB).toMatch(/^Bearer \S+$/)
    expect(authA).not.toBe(authB)
    const parsedConfig = MemorySessionMcpConfigSchema.parse(
      configsBySession.get('s08-mcp-contract-a')![0]!.config
    )
    expect(parsedConfig.transport).toBe('http')
    expect(parsedConfig.url).toBe(value.upstream.url)
    expect(parsedConfig.toolOperations).toEqual(FIVE_TOOL_OPERATIONS)
    expect(parsedConfig.headers?.authorization).toMatch(/^Bearer synthetic-loopback-1-/)
    const missingConfig = MemorySessionMcpConfigSchema.parse(
      configsBySession.get('s08-mcp-missing-upstream')![0]!.config
    )
    expect(missingConfig).toMatchObject({
      headers: { 'x-fake-bank': 'bank-bot-a' }
    })
    expect(missingConfig.headers).not.toHaveProperty('authorization')
    const authAs = configsBySession
      .get('s08-mcp-contract-a')!
      .map((entry) => MemorySessionMcpConfigSchema.parse(entry.config).headers?.authorization)
    expect(new Set(authAs).size).toBe(1)
    expect(authAs[0]).toBe(parsedConfig.headers?.authorization)
    const upstreamSecretA = (parsedConfig.headers?.authorization ?? '').replace(/^Bearer /, '')
    const upstreamSecretB = (
      MemorySessionMcpConfigSchema.parse(configsBySession.get('s08-mcp-contract-b')![0]!.config)
        .headers?.authorization ?? ''
    ).replace(/^Bearer /, '')
    expect(upstreamSecretA).not.toBe(upstreamSecretB)
    expect(authA).not.toContain(upstreamSecretA)
    expect(authB).not.toContain(upstreamSecretB)
    const serializedClients = JSON.stringify([toolsA, toolsB, toolsMissing])
    expect(serializedClients).not.toContain(upstreamSecretA)
    expect(serializedClients).not.toContain(upstreamSecretB)
    expect(serializedClients).not.toContain(value.upstream.url)

    const initializeExpected = {
      jsonrpc: '2.0',
      id: 7,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-mem', version: '1.0.0' }
      }
    }
    const initialized = await rawMcp(toolsA, {
      jsonrpc: '2.0',
      id: 7,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 's08', version: '1' }
      }
    })
    expect(initialized.status).toBe(200)
    expect(initialized.json).toEqual(initializeExpected)
    const initCall = value.upstream.calls.at(-1)!
    expect(initCall.authorization).toBe(`Bearer ${upstreamSecretA}`)
    expect(initCall.headers).toMatchObject({
      'x-orca-memory-bot-id': 'bot-a',
      'x-orca-memory-provider': 'fake-mem',
      'x-orca-memory-session-id': 's08-mcp-contract-a',
      'x-orca-memory-session-role': 'worker-dispatch'
    })
    const notification = await rawMcp(toolsA, {
      jsonrpc: '2.0',
      method: 'notifications/initialized'
    })
    expect(notification.status).toBe(202)
    expect(notification.text).toBe('')

    const listed = await rawMcp(toolsA, { jsonrpc: '2.0', id: 8, method: 'tools/list' })
    expect(listed.status).toBe(200)
    expect(listed.json).toEqual({
      jsonrpc: '2.0',
      id: 8,
      result: {
        tools: [
          { name: 'recall', description: 'Recall memory', inputSchema: { type: 'object' } },
          { name: 'write', description: 'Write memory', inputSchema: { type: 'object' } },
          {
            name: 'accept_experience',
            description: 'Extra accept_experience tool',
            inputSchema: { type: 'object' }
          },
          {
            name: 'list_experiences',
            description: 'Extra list_experiences tool',
            inputSchema: { type: 'object' }
          },
          {
            name: 'review_experience',
            description: 'Extra review_experience tool',
            inputSchema: { type: 'object' }
          }
        ]
      }
    })

    const calls: [string, Record<string, unknown>][] = [
      ['recall', { query: 'S08-CONTRACT-ACCEPT' }],
      ['write', { content: 'S08-CONTRACT-ACCEPT-MEMORY' }],
      ['accept_experience', { experienceId: 'exp-1', decision: 'accept' }],
      ['list_experiences', {}],
      ['review_experience', { experienceId: 'exp-1' }]
    ]
    for (const [tool, args] of calls) {
      const before = value.upstream.calls.length
      const result = await mcpCall(toolsA, { tool, ...args })
      expect(result.status).toBe(200)
      expect(value.upstream.calls.length).toBe(before + 1)
      const forwarded = value.upstream.calls.at(-1)!
      expect(forwarded.authorization).toBe(`Bearer ${upstreamSecretA}`)
      expect(forwarded.botId).toBe('bot-a')
      expect(forwarded.headers['x-orca-memory-provider']).toBe('fake-mem')
    }

    const forgedIdentityBefore = value.upstream.calls.length
    const forgedIdentity = await mcpCall(
      toolsA,
      { tool: 'recall', query: 'S08-CONTRACT-FORGED' },
      { 'x-orca-memory-bot-id': 'bot-b' }
    )
    expect(forgedIdentity.status).toBe(403)
    expect(value.upstream.calls.length).toBe(forgedIdentityBefore)
    expect(JSON.stringify(forgedIdentity.json)).toContain(
      'cannot override trusted Orca memory identity'
    )
    const forgedGrantBefore = value.upstream.calls.length
    const forgedGrant = await mcpCall(
      toolsA,
      { tool: 'recall', query: 'S08-CONTRACT-FORGED' },
      { authorization: 'Bearer synthetic-forged-grant' }
    )
    expect(forgedGrant.status).toBe(401)
    const missingGrantResponse = await fetch(serverA.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' })
    })
    expect(missingGrantResponse.status).toBe(401)
    expect(value.upstream.calls.length).toBe(forgedGrantBefore)

    const savedBefore = value.upstream.calls.length
    const probe = await mcpCall(
      toolsA,
      {
        tool: 'accept_experience',
        experienceId: 'exp-saved',
        decision: 'accept',
        probe: 'S08-CONTRACT-PROBE'
      },
      { 'x-fake-bank': 'forged-bank', 'x-fake-key': 'forged-key', cookie: 'session=forged' }
    )
    expect(probe.status).toBe(200)
    expect(probe.json).toMatchObject({
      ok: true,
      accepted: true,
      tool: 'accept_experience',
      probe: 'S08-CONTRACT-PROBE'
    })
    expect(value.upstream.calls.length).toBe(savedBefore + 1)
    const savedCall = value.upstream.calls.at(-1)!
    expect(savedCall.authorization).toBe(`Bearer ${upstreamSecretA}`)
    expect(savedCall.bank).toBe('bank-bot-a')
    expect(savedCall.key).toBe('bot-key-bot-a-secret')
    expect(savedCall.cookie).toBe('')

    const missingUpstream = await rawMcp(toolsMissing, {
      jsonrpc: '2.0',
      id: 10,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 's08', version: '1' }
      }
    })
    expect(missingUpstream.status).toBe(403)
    expect(missingUpstream.headers.get('www-authenticate')).toBeNull()
    expect(missingUpstream.json).toEqual({ error: 'unauthorized_upstream' })
    expect(value.upstream.calls.at(-1)!.authorization).toBe('')
  })
}
