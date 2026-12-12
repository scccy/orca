import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MockHindsightServer } from './__fixtures__/mock-hindsight-server.js'
import {
  BotScopeViolationError,
  BotToolRelayScopeGuard,
  HindsightMemoryProvider,
  HindsightUnsupportedCapabilityError
} from './index.js'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

describe('orca-memory-hindsight plugin', () => {
  let server: MockHindsightServer
  let endpoint: string

  beforeEach(async () => {
    server = new MockHindsightServer()
    endpoint = await server.start()
  })

  afterEach(async () => {
    await server.stop()
  })

  it('declares valid v2 trusted-worker manifest with Hindsight SPI contract', () => {
    const manifestPath = resolve(import.meta.dirname, '../orca-plugin.json')
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (!isRecord(manifest) || !isRecord(manifest.contributes)) {
      throw new Error('Expected manifest object with contributes')
    }
    const providers = Array.isArray(manifest.contributes.memoryProviders)
      ? manifest.contributes.memoryProviders.filter(isRecord)
      : []

    expect(manifest.manifestVersion).toBe(2)
    expect(manifest.execution).toBe('trusted-worker')
    const [provider] = providers
    expect(provider.id).toBe('hindsight')
    expect(provider.name).toBe('Hindsight')
    expect(provider.capabilities).toEqual({
      autoInject: true,
      autoRetain: true,
      sharedKnowledgeBase: true,
      autoProvisionBotKey: true,
      deepReflect: true,
      managedPages: true,
      nativeAclIsolation: false,
      degradedFallback: true
    })
    const adminFields = Array.isArray(provider.adminConfigSchema)
      ? provider.adminConfigSchema.filter(isRecord)
      : []
    const botFields = Array.isArray(provider.botConfigSchema)
      ? provider.botConfigSchema.filter(isRecord)
      : []
    expect(adminFields.map((f) => f.key)).toEqual([
      'endpoint',
      'adminToken',
      'reflectTimeoutMs',
      'extractionMode'
    ])
    expect(botFields.map((f) => f.key)).toEqual(['botKey', 'autoInjectMode'])
  })

  it('maps 3-layer Hindsight scopes accurately in describeScopes without forcing 4 layers', () => {
    const provider = new HindsightMemoryProvider({ adminConfig: { endpoint } })
    const scopes = provider.describeScopes({
      botId: 'reviewer',
      projectKey: 'orca-app',
      sessionId: 'sess-42'
    })

    expect(scopes).toHaveLength(3)
    expect(scopes.map((s) => s.layer)).toEqual(['L1+L2', 'L3', 'L4'])
    expect(scopes[0]).toMatchObject({
      bankId: 'orca::bot::reviewer',
      permission: 'rw',
      tags: ['scope:private', 'project:orca-app'],
      observationScopes: 'per_tag'
    })
    expect(scopes[1]).toMatchObject({
      kbId: 'kb::proj::orca-app',
      linkedToBankId: 'orca::bot::reviewer',
      permission: 'ro',
      active: true
    })
    expect(scopes[2]).toMatchObject({
      permission: 'local',
      active: true
    })
  })

  it('creates project KB, deduplicates docs by SHA-256, and natively links KB for single-reflect', async () => {
    const provider = new HindsightMemoryProvider({ adminConfig: { endpoint } })
    const kb = await provider.sharedKnowledge.ensureProjectKB({ projectKey: 'orca' })
    expect(kb).toEqual({ kbId: 'kb::proj::orca', created: true })

    const kbSecond = await provider.sharedKnowledge.ensureProjectKB({ projectKey: 'orca' })
    expect(kbSecond).toEqual({ kbId: 'kb::proj::orca', created: false })

    const firstIngest = await provider.sharedKnowledge.ingestProjectDocs(kb.kbId, [
      { documentId: 'arch', content: 'Use pnpm check:changed before PR handoff.' }
    ])
    expect(firstIngest.ingestedDocumentIds).toEqual(['arch'])
    expect(firstIngest.skippedUnchangedDocumentIds).toEqual([])

    const secondIngest = await provider.sharedKnowledge.ingestProjectDocs(kb.kbId, [
      { documentId: 'arch', content: 'Use pnpm check:changed before PR handoff.' }
    ])
    expect(secondIngest.ingestedDocumentIds).toEqual([])
    expect(secondIngest.skippedUnchangedDocumentIds).toEqual(['arch'])

    const linkRes = await provider.sharedKnowledge.linkBotToProjectKB(
      { botId: 'coder' },
      kb.kbId,
      'ro'
    )
    expect(linkRes).toEqual({ bankId: 'orca::bot::coder', linkedKBIds: [kb.kbId] })
    expect(await provider.sharedKnowledge.listLinkedKBs({ botId: 'coder' })).toEqual([kb.kbId])

    const turn = await provider.beforeTurn(
      { botId: 'coder', projectKey: 'orca' },
      { prompt: 'pre-handoff checks', timeoutMs: 2000 }
    )
    expect(turn?.strategyUsed).toBe('reflect')
    expect(turn?.context).toContain('Use pnpm check:changed before PR handoff.')
    expect(turn?.degraded).toBe(false)

    await provider.sharedKnowledge.unlinkBotFromProjectKB({ botId: 'coder' }, kb.kbId)
    expect(await provider.sharedKnowledge.listLinkedKBs({ botId: 'coder' })).toEqual([])
  })

  it('executes 3-level beforeTurn fallback (reflect -> pages -> recall -> null) within timeoutMs', async () => {
    const provider = new HindsightMemoryProvider({ adminConfig: { endpoint } })
    await provider.client.ensureMemoryBank('orca::bot::alpha')
    const bank = server.banks.get('orca::bot::alpha')!
    bank.pages.push({ id: 'kp-1', name: 'Build Rules', snippet: 'Always run oxlint' })
    bank.memories.push({
      id: 'm-1',
      content: 'Use Vitest maxWorkers=2 locally',
      documentId: 'note-1',
      tags: ['scope:private'],
      metadata: {}
    })

    // 1) reflect 500 -> falls back to pages
    server.behavior.reflectStatus = 500
    const pagesHit = await provider.beforeTurn(
      { botId: 'alpha' },
      { prompt: 'oxlint', timeoutMs: 1000 }
    )
    expect(pagesHit?.strategyUsed).toBe('pages')
    expect(pagesHit?.degraded).toBe(true)
    expect(pagesHit?.fallbackChain).toEqual(['reflect', 'pages'])
    expect(pagesHit?.context).toContain('Build Rules')

    // 2) reflect slow timeout + pages 500 -> falls back to recall within total timeoutMs budget
    server.behavior.reflectStatus = 200
    server.behavior.reflectDelayMs = 400
    server.behavior.pagesStatus = 500
    const started = performance.now()
    const recallHit = await provider.beforeTurn(
      { botId: 'alpha' },
      { prompt: 'vitest', timeoutMs: 200 }
    )
    const elapsed = performance.now() - started
    expect(elapsed).toBeLessThan(350)
    expect(recallHit?.strategyUsed).toBe('recall')
    expect(recallHit?.fallbackChain).toEqual(['reflect', 'pages', 'recall'])
    expect(recallHit?.context).toContain('Use Vitest maxWorkers=2 locally')

    // 3) all fail -> returns null without throwing
    server.behavior.recallStatus = 500
    const none = await provider.beforeTurn(
      { botId: 'alpha' },
      { prompt: 'anything', timeoutMs: 150 }
    )
    expect(none).toBeNull()
  })

  it('stages L4 turns locally, flushes incremental retain with per_tag, and handles Correction: overwrite', async () => {
    const provider = new HindsightMemoryProvider({ adminConfig: { endpoint } })
    const scope = { botId: 'editor', projectKey: 'orca', sessionId: 's-1' }

    const staged = await provider.afterTurn(scope, {
      deltaMessages: [{ role: 'user', content: 'Remember we use oxfmt' }],
      outcome: 'in_progress'
    })
    expect(staged).toMatchObject({ stagedCount: 1, flushed: false, retained: false })

    const flushed = await provider.afterTurn(scope, {
      deltaMessages: [{ role: 'assistant', content: 'Noted, using oxfmt.' }],
      outcome: 'completed'
    })
    expect(flushed).toMatchObject({
      stagedCount: 0,
      flushed: true,
      retained: true,
      tags: ['scope:private', 'project:orca']
    })

    // First write then Correction: overwrite with deterministic document_id & update_mode='replace'
    const first = await provider.write(scope, {
      content: 'Correction: test-runner Use jest for unit tests'
    })
    expect(first.correctionApplied).toBe(true)
    expect(first.documentId).toBe('correction::test-runner')

    const second = await provider.write(scope, {
      content: 'Correction: test-runner Use vitest instead of jest'
    })
    expect(second.documentId).toBe('correction::test-runner')

    const recalled = await provider.recall(scope, { query: 'test-runner' })
    expect(recalled.items.some((i) => i.text.includes('vitest'))).toBe(true)
    expect(recalled.items.some((i) => i.text.includes('Use jest for unit tests'))).toBe(false)

    // Legacy /knowledge-base/* pages fallback & browse/forget
    server.behavior.legacyPagesOnly = true
    server.banks.get('orca::bot::editor')!.pages.push({
      id: 'kp-legacy',
      name: 'Conventions',
      description: 'Repo conventions'
    })
    const browsed = await provider.browse(scope)
    expect(browsed.pages.map((p) => p.name)).toContain('Conventions')
    expect(browsed.documents.some((d) => d.id === 'correction::test-runner')).toBe(true)

    const forgot = await provider.forget(scope, { documentId: 'correction::test-runner' })
    expect(forgot.deletedDocumentIds).toEqual(['correction::test-runner'])
  })

  it('enforces BotToolRelay scope guard and blocks unauthorized bankId or ro KB writes', async () => {
    const relayGuard = new BotToolRelayScopeGuard('test-relay-secret')
    const issuer = new HindsightMemoryProvider({ adminConfig: { endpoint }, relayGuard })
    const { token, claims } = await issuer.provisionBotKey({
      botId: 'bot-a',
      projectKey: 'proj-x'
    })

    expect(claims.memoryBankId).toBe('orca::bot::bot-a')
    expect(claims.linkedKBIds).toEqual(['kb::proj::proj-x'])
    expect(claims.permissions).toEqual({
      'orca::bot::bot-a': 'rw',
      'kb::proj::proj-x': 'ro'
    })

    // Direct guard checks
    expect(() => relayGuard.authorizeBankRequest(token, 'orca::bot::bot-a', 'write')).not.toThrow()
    expect(() => relayGuard.authorizeBankRequest(token, 'kb::proj::proj-x', 'read')).not.toThrow()
    expect(() => relayGuard.authorizeBankRequest(token, 'kb::proj::proj-x', 'write')).toThrow(
      BotScopeViolationError
    )
    expect(() => relayGuard.authorizeBankRequest(token, 'orca::bot::bot-b', 'read')).toThrow(
      BotScopeViolationError
    )

    // Provider-level guard blocks cross-bot access before any HTTP call
    const scopedProvider = new HindsightMemoryProvider({
      adminConfig: { endpoint },
      botConfig: { botKey: token },
      relayGuard
    })
    const reqCountBefore = server.requests.length
    await expect(
      scopedProvider.recall({ botId: 'bot-b', projectKey: 'proj-x' }, { query: 'secrets' })
    ).rejects.toThrow(BotScopeViolationError)
    expect(server.requests.length).toBe(reqCountBefore)
  })

  it('probes disabled knowledge_banks capability and reports degraded status cleanly', async () => {
    server.behavior.knowledgeBanksEnabled = false
    const provider = new HindsightMemoryProvider({ adminConfig: { endpoint } })

    const diag = await provider.diagnose({ botId: 'bot-a', projectKey: 'proj-x' })
    expect(diag.reachable).toBe(true)
    expect(diag.degraded).toBe(true)
    expect(diag.features.knowledgeBanks).toBe(false)

    await expect(
      provider.sharedKnowledge.ensureProjectKB({ projectKey: 'proj-x' })
    ).rejects.toThrow(HindsightUnsupportedCapabilityError)
  })
})
