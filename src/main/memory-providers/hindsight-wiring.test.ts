import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MockHindsightServer } from '../../packages/orca-memory-hindsight/src/__fixtures__/mock-hindsight-server'
import type { Bot } from '../../shared/bot-types'
import { localBotHomeFilesystem } from '../bots/bot-home'
import { readBotPreamble } from '../bots/bot-preamble'
import { ORCA_MEMORY_MCP_TOKEN_ENV } from './memory-runtime-coordinator'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { MEMORY_PROVIDER_METHODS } from '../runtime/rpc/methods/memory-providers'
import {
  createHindsightPluginService,
  createWiringMemoryService,
  installFakeEncryptedSecretStore,
  makeWiringBot
} from './hindsight-wiring.test-fixtures'

describe('orca-memory-hindsight Core wiring end-to-end', () => {
  const tempDirs: string[] = []
  const disposers: (() => Promise<void>)[] = []
  let resetSecretStore: (() => void) | null = null
  const originalExitCode = process.exitCode

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    process.exitCode = originalExitCode
    resetSecretStore?.()
    resetSecretStore = null
    await Promise.all(disposers.splice(0).map((fn) => fn()))
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('discovers hindsight via plugin manifest, isolates multi-bot project state, degrades cleanly, and wires orca memory CLI', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-hs-e2e-'))
    tempDirs.push(root)
    resetSecretStore = installFakeEncryptedSecretStore()

    const userDataPath = join(root, 'user-data')
    const botsRoot = join(root, 'bots')
    const repoDir = join(root, 'repo')
    const homeDir = join(root, 'cli-home')
    const dshHomeDir = join(homeDir, '.dsh')
    await mkdir(join(repoDir, 'docs'), { recursive: true })
    await mkdir(join(botsRoot, 'alpha', 'memory'), { recursive: true })
    await mkdir(join(botsRoot, 'beta', 'memory'), { recursive: true })
    await mkdir(join(homeDir, '.claude'), { recursive: true })
    await mkdir(dshHomeDir, { recursive: true })
    await writeFile(join(dshHomeDir, 'cordis.yml'), 'plugins: {}\n', 'utf8')
    await writeFile(
      join(repoDir, 'README.md'),
      '# Shared Project\nUse pnpm check:changed.\n',
      'utf8'
    )
    await writeFile(join(repoDir, 'docs', 'architecture.md'), 'Two bots share this repo.\n', 'utf8')
    await writeFile(join(botsRoot, 'alpha', 'SOUL.md'), 'Alpha soul rules.', 'utf8')
    await writeFile(
      join(botsRoot, 'alpha', 'MEMORY.md'),
      '- Secret local note alpha-native-only.',
      'utf8'
    )

    const server = new MockHindsightServer()
    const endpoint = await server.start()
    disposers.push(() => server.stop())

    const pluginDir = resolve('src/packages/orca-memory-hindsight')
    const { pluginService, pluginKey } = await createHindsightPluginService({
      userDataPath,
      pluginDir
    })
    disposers.push(() => pluginService.dispose())

    const bots: Bot[] = [
      makeWiringBot({
        id: 'bot-alpha',
        name: 'Alpha',
        folder: 'alpha',
        folderWorkspaceId: 'ws-alpha',
        chatSessionId: 'sess-alpha',
        projectId: 'proj-shared',
        nativeMemory: { on: false },
        externalMemory: { on: true, providerId: 'hindsight', autoInjectMode: 'auto' }
      }),
      makeWiringBot({
        id: 'bot-beta',
        name: 'Beta',
        folder: 'beta',
        folderWorkspaceId: 'ws-beta',
        chatSessionId: 'sess-beta',
        projectId: 'proj-shared',
        nativeMemory: { on: false },
        externalMemory: { on: true, providerId: 'hindsight', autoInjectMode: 'auto' }
      })
    ]

    const relayRequests: { url: string; headers: Record<string, string> }[] = []
    const { service, relay } = createWiringMemoryService({
      userDataPath,
      botsRoot,
      repoDir,
      projectId: 'proj-shared',
      bots: () => bots,
      pluginService,
      relayUpstream: async (url, init) => {
        const headers: Record<string, string> = {}
        new Headers(init?.headers).forEach((v, k) => {
          headers[k.toLowerCase()] = v
        })
        relayRequests.push({ url, headers })
        return new Response(JSON.stringify({ jsonrpc: '2.0', result: { ok: true } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
    })
    disposers.push(async () => service.dispose())

    const runtime = {
      getRuntimeId: () => 'e2e-runtime',
      memoryProviders: service,
      bots: {
        list: () => bots,
        update: async (botId: string, updater: (cur: Bot) => Partial<Bot>) => {
          const idx = bots.findIndex((b) => b.id === botId)
          if (idx === -1) {
            throw new Error(`Bot ${botId} not found`)
          }
          bots[idx] = { ...bots[idx], ...updater(bots[idx]) }
          return bots[idx]
        }
      }
    }
    const dispatcher = new RpcDispatcher({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime fixture exposes exact subset used by MEMORY_PROVIDER_METHODS.
      runtime: runtime as unknown as OrcaRuntimeService,
      methods: MEMORY_PROVIDER_METHODS
    })
    const rpc = (method: string, params: unknown, caller = DESKTOP_RPC_CALLER) =>
      dispatcher.dispatch({ id: `${method}-e2e`, authToken: 't', method, params }, { caller })

    // 1. Plugin-driven discovery (zero hardcoding in Core).
    const registered = service.registry.getEntry('hindsight')
    expect(registered?.source).toBe('plugin')
    expect(registered?.pluginKey).toBe(pluginKey)

    // 2. Full RPC chain: admin config split, list, diagnose, describeBotScopes, provisionBotKey.
    const updateRes = await rpc('memoryProviders.updateAdminConfig', {
      providerId: 'hindsight',
      adminConfig: {
        endpoint,
        adminToken: 'hs_admin_top_secret_value',
        reflectTimeoutMs: '120',
        extractionMode: 'concise'
      }
    })
    expect(updateRes.ok).toBe(true)
    expect(JSON.stringify(updateRes)).not.toContain('hs_admin_top_secret_value')
    expect(await readFile(service.configStore.path, 'utf8')).not.toContain(
      'hs_admin_top_secret_value'
    )

    const listRes = await rpc('memoryProviders.list', {})
    expect(listRes).toMatchObject({
      ok: true,
      result: {
        providers: [
          {
            descriptor: { id: 'hindsight', pluginId: pluginKey },
            adminSecretConfigured: { adminToken: true }
          }
        ]
      }
    })
    const diagRes = await rpc('memoryProviders.diagnose', { providerId: 'hindsight' })
    expect(diagRes).toMatchObject({
      ok: true,
      result: { enabled: true, providerId: 'hindsight', status: { ok: true, state: 'connected' } }
    })

    const scopesRes = await rpc('memoryProviders.describeBotScopes', { botId: 'bot-alpha' })
    expect(scopesRes.ok).toBe(true)
    const rawScopes =
      scopesRes.ok &&
      typeof scopesRes.result === 'object' &&
      scopesRes.result !== null &&
      'scopes' in scopesRes.result &&
      Array.isArray(scopesRes.result.scopes)
        ? scopesRes.result.scopes
        : []
    const scopeSummary = rawScopes.map((entry) => {
      if (typeof entry !== 'object' || entry === null) {
        return ''
      }
      const id = 'id' in entry ? String(entry.id) : ''
      const permission = 'permission' in entry ? String(entry.permission) : ''
      const location = 'location' in entry ? String(entry.location) : ''
      return `${id}:${permission}:${location}`
    })
    expect(scopeSummary).toEqual([
      expect.stringContaining('l1-l2-memory-bank:rw:Bank: orca::bot::bot-alpha'),
      expect.stringContaining('l3-project-kb:ro:Knowledge Bank: kb::proj::'),
      expect.stringContaining('l4-session-staging:local:Local buffer')
    ])

    await rpc('memoryProviders.setDelegation', { delegateBotId: 'bot-alpha' })
    const provAlpha = await rpc(
      'memoryProviders.provisionBotKey',
      { botId: 'bot-alpha', actingBotId: 'bot-alpha' },
      LOCAL_CLI_RPC_CALLER
    )
    const provBeta = await rpc(
      'memoryProviders.provisionBotKey',
      { botId: 'bot-beta', actingBotId: 'bot-alpha' },
      LOCAL_CLI_RPC_CALLER
    )
    expect(provAlpha.ok).toBe(true)
    expect(provBeta.ok).toBe(true)
    const fieldOptions = await rpc('memoryProviders.listFieldOptions', {
      providerId: 'hindsight',
      fieldKey: 'memoryBankId',
      botId: 'bot-alpha'
    })
    expect(fieldOptions).toMatchObject({
      ok: true,
      result: {
        options: expect.arrayContaining([
          expect.objectContaining({ value: 'orca::bot::bot-alpha' })
        ])
      }
    })
    expect(JSON.stringify(provAlpha)).not.toContain('orca_hs_bot_v1.')
    const alphaSecrets = await service.credentialStore.getBotSecretsInternal(
      'bot-alpha',
      'hindsight'
    )
    expect(alphaSecrets.botKey).toMatch(/^orca_hs_bot_v1\./)

    // 3. Multi-bot same-project KB sync (once + deduped re-run linking both bots) & independent banks + Relay lock.
    const firstSync = await rpc('memoryProviders.syncProjectKb', {
      providerId: 'hindsight',
      botId: 'bot-alpha',
      directory: repoDir,
      linkBot: true
    })
    expect(firstSync).toMatchObject({
      ok: true,
      result: { created: true, ingestedCount: 2, linked: true }
    })
    const secondSync = await rpc('memoryProviders.syncProjectKb', {
      providerId: 'hindsight',
      botId: 'bot-beta',
      directory: repoDir,
      linkBot: true
    })
    expect(secondSync).toMatchObject({
      ok: true,
      result: { created: false, ingestedCount: 0, linked: true }
    })
    expect(server.knowledgeBanks.size).toBe(1)
    expect(server.banks.get('orca::bot::bot-alpha')?.knowledgeBanks).toEqual(
      server.banks.get('orca::bot::bot-beta')?.knowledgeBanks
    )

    // Write distinct facts per bot + verify isolation and cross-bot relay scope rejection.
    const alphaScope = await service.resolveBotScope({ botId: 'bot-alpha' })
    const betaScope = await service.resolveBotScope({ botId: 'bot-beta' })
    const alphaAuth = {
      ...(await service.registry.resolveAuthFor('hindsight', 'bot-alpha')),
      botConfig: bots[0].externalMemory?.botConfig ?? {}
    }
    const betaAuth = {
      ...(await service.registry.resolveAuthFor('hindsight', 'bot-beta')),
      botConfig: bots[1].externalMemory?.botConfig ?? {}
    }
    await registered!.provider.write({
      ctx: alphaScope.ctx,
      content: 'Alpha private deploy key.',
      auth: alphaAuth
    })
    await registered!.provider.write({
      ctx: betaScope.ctx,
      content: 'Beta private sprint note.',
      auth: betaAuth
    })
    await expect(
      registered!.provider.write({
        ctx: alphaScope.ctx,
        content: 'Cross-bot attack',
        auth: betaAuth
      })
    ).rejects.toThrow(/outside bot scope/)

    const betaRecall = await rpc('memoryProviders.testRecall', {
      botId: 'bot-beta',
      query: 'deploy'
    })
    expect(JSON.stringify(betaRecall)).not.toContain('Alpha private deploy key')

    // Loopback BotToolRelay verifies MCP scope lock and upstream header injection without leaking botKey.
    const mcpTools = await service.coordinator.resolveSessionMemoryTools(
      {
        sessionId: 'sess-alpha',
        provider: 'claude',
        location: {
          workspaceId: 'folder:ws-alpha',
          executionHostId: 'local',
          wslDistro: null,
          workspaceKind: 'folder'
        }
      },
      join(botsRoot, 'alpha'),
      SessionMcpTools.none
    )
    const relayServer = mcpTools.servers[0]
    expect('url' in relayServer).toBe(true)
    const relayToken = mcpTools.env[ORCA_MEMORY_MCP_TOKEN_ENV]
    const okRelay = await fetch('url' in relayServer ? relayServer.url : '', {
      method: 'POST',
      headers: { authorization: `Bearer ${relayToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 })
    })
    expect(okRelay.status).toBe(200)
    expect(relayRequests[0]?.headers['x-orca-memory-bot-id']).toBe('bot-alpha')
    const wrongProvider = await fetch(
      ('url' in relayServer ? relayServer.url : '').replace('hindsight', 'wrong-provider'),
      { method: 'POST', headers: { authorization: `Bearer ${relayToken}` }, body: '{}' }
    )
    expect(wrongProvider.status).toBe(403)
    await relay.revoke('bot-alpha')

    // Independent switch: nativeMemory=false skips MEMORY.md while externalMemory runs beforeTurn & afterTurn.
    const preamble = await readBotPreamble(localBotHomeFilesystem, bots[0], join(botsRoot, 'alpha'))
    expect(preamble).toContain('Alpha soul rules.')
    expect(preamble).not.toContain('alpha-native-only')

    const normalBeforeTurn = await service.coordinator.beforeTurnRecall({
      sessionId: 'sess-alpha',
      workspaceId: 'folder:ws-alpha',
      message: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'deploy' }] }
    })
    expect(normalBeforeTurn).toContain('Alpha private deploy key.')

    // Force reflect timeout -> fallback chain exercises reflect -> pages -> recall cleanly.
    const reqCountBeforeFallback = server.requests.length
    server.behavior.reflectDelayMs = 250
    const degradedBeforeTurn = await service.coordinator.beforeTurnRecall({
      sessionId: 'sess-alpha',
      workspaceId: 'folder:ws-alpha',
      message: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'deploy' }] }
    })
    expect(degradedBeforeTurn).toContain('Alpha private deploy key.')
    const fallbackPaths = server.requests.slice(reqCountBeforeFallback).map((r) => r.path)
    expect(fallbackPaths).toEqual(
      expect.arrayContaining([
        '/v1/default/banks/orca%3A%3Abot%3A%3Abot-alpha/reflect',
        expect.stringContaining('/memories/recall')
      ])
    )
    expect(fallbackPaths.some((p) => p.includes('/pages') || p.includes('/knowledge-base'))).toBe(
      true
    )

    // Total outage (reflect delay + pages 503 + recall 503) degrades cleanly to null.
    server.behavior.pagesStatus = 503
    server.behavior.recallStatus = 503
    const fullFallbackNull = await service.coordinator.beforeTurnRecall({
      sessionId: 'sess-alpha',
      workspaceId: 'folder:ws-alpha',
      message: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'deploy' }] }
    })
    expect(fullFallbackNull).toBeNull()
    server.behavior.reflectDelayMs = 0
    server.behavior.pagesStatus = 200
    server.behavior.recallStatus = 200

    await service.coordinator.afterTurnRetain({
      sessionId: 'sess-alpha',
      workspaceId: 'folder:ws-alpha',
      turnId: 'turn-e2e-1',
      messages: [
        {
          role: 'user',
          text: 'Token hs_admin_top_secret_value and sk-proj-secret1234567890abcdef'
        },
        { role: 'assistant', text: 'Saved safe summary for release checklist.' }
      ]
    })
    const alphaMemText = (server.banks.get('orca::bot::bot-alpha')?.memories ?? [])
      .map((m) => m.content)
      .join('\n')
    expect(alphaMemText).not.toContain('hs_admin_top_secret_value')
    expect(alphaMemText).not.toContain('sk-proj-secret1234567890abcdef')
    expect(alphaMemText).toContain('Saved safe summary')

    // 4. Multi-CLI loop via runCliMain: install --defer-in-orca -> status -> ORCA_STRUCTURED_SESSION=1 defer -> uninstall.
    const cliMainPath = '../../cli/cli-main'
    const { runCliMain } = await import(cliMainPath)
    const cliStdout: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      cliStdout.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      return true
    })
    await runCliMain(
      [
        'memory',
        'install',
        '--targets',
        'dsh,claude',
        '--defer-in-orca',
        '--endpoint',
        endpoint,
        '--home-dir',
        homeDir,
        '--dsh-home',
        dshHomeDir,
        '--json'
      ],
      repoDir
    )
    expect(JSON.parse(cliStdout.join(''))).toMatchObject({
      results: [
        { target: 'dsh', changed: true },
        { target: 'claude', changed: true }
      ]
    })
    cliStdout.length = 0
    vi.stubEnv('ORCA_STRUCTURED_SESSION', '1')
    await runCliMain(
      [
        'memory',
        'bridge',
        '--target',
        'claude',
        '--hook',
        'prompt',
        '--prompt',
        'check:changed',
        '--cwd',
        repoDir,
        '--home-dir',
        homeDir
      ],
      repoDir
    )
    expect(cliStdout.join('')).toBe('')
    await runCliMain(
      [
        'memory',
        'uninstall',
        '--targets',
        'dsh,claude',
        '--home-dir',
        homeDir,
        '--dsh-home',
        dshHomeDir,
        '--json'
      ],
      repoDir
    )
    expect(cliStdout.join('')).toContain('"changed": true')
  })
})
