import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type {
  MemoryProviderMigrationConfirmResult,
  MemoryProviderMigrationPreviewResult
} from '../../../../shared/memory-providers'
import type { MemoryProviderCapabilities } from '../../../../shared/memory-providers/memory-provider-schemas'
import {
  deriveRecallExpectedMarkers,
  deriveRecallTopic,
  verifyRecallMatchesMarkers
} from '../../../memory-providers/memory-migration-source'
import {
  ADMIN_SECRET,
  expectFail,
  expectResult,
  installFakeEncryptedSecretStore,
  makeBot,
  makeBotHome,
  makeFakeProvider,
  makeHarness,
  seedAdminConfig,
  seedBotBinding,
  snapshotFiles
} from './memory-providers-test-harness'

describe('ORCA-39/40 per-bot native memory migration', () => {
  const tempDirs: string[] = []
  let resetStore: (() => void) | null = null

  afterEach(async () => {
    resetStore?.()
    resetStore = null
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  const setup = async (options: {
    bots: Bot[]
    markers?: Record<string, string>
    topics?: Record<string, string>
    capabilities?: Partial<MemoryProviderCapabilities>
  }) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-migration-'))
    tempDirs.push(dir)
    const botsRoot = join(dir, 'bots')
    await mkdir(botsRoot, { recursive: true })
    resetStore = installFakeEncryptedSecretStore()
    const harness = makeHarness(dir, options.bots, botsRoot)
    const fake = makeFakeProvider({
      capabilities: { nativeMemoryMigration: true, ...options.capabilities }
    })
    harness.memoryProviders.registry.registerProvider(fake.provider)
    await seedAdminConfig(harness.call)
    for (const bot of options.bots) {
      if (bot.externalMemory?.on) {
        await seedBotBinding(harness.memoryProviders, options.bots, bot.id)
      }
      await makeBotHome(
        botsRoot,
        bot,
        options.markers?.[bot.id] ?? `${bot.id} marker`,
        options.topics?.[bot.id] ?? `${bot.id} memories`
      )
    }
    return { ...harness, dir, botsRoot, fake }
  }

  const makeBoundBot = (id: string, name: string, folder: string, providerId = 'fake-mem'): Bot =>
    makeBot({
      id,
      name,
      folder,
      folderWorkspaceId: `ws-${id}`,
      externalMemory: { on: true, providerId, botConfig: { bank_id: `bank-${id}` } }
    })

  it('previews without external writes, confirms A then B into isolated banks, and verifies external recall without cross-bot leakage', async () => {
    const bots = [
      makeBoundBot('bot-a', 'Bot Alpha', 'alpha'),
      makeBoundBot('bot-b', 'Bot Beta', 'beta')
    ]
    const { call, botsRoot, fake, botsList } = await setup({
      bots,
      markers: { 'bot-a': 'alpha ZEBRA-A-7f3a', 'bot-b': 'beta ZEBRA-B-9c2d' },
      topics: { 'bot-a': 'alpha memories', 'bot-b': 'beta memories' }
    })
    const before = await snapshotFiles(botsRoot)

    const preview = expectResult<MemoryProviderMigrationPreviewResult>(
      await call('memoryProviders.previewMigration', {
        providerId: 'fake-mem',
        botIds: ['bot-a', 'bot-b']
      })
    )
    expect(preview.supported).toBe(true)
    expect(preview.source).toBe('native-memory')
    expect(preview.bots.map((bot) => bot.status)).toEqual(['ready', 'ready'])
    expect(preview.bots[0].botName).toBe('Bot Alpha')
    expect(preview.bots[1].botName).toBe('Bot Beta')
    expect(preview.bots[0].source.totalFiles).toBe(2)
    expect(preview.bots[0].source.digest).not.toBe(preview.bots[1].source.digest)
    expect(preview.bots[0].previewToken).not.toBe(preview.bots[1].previewToken)
    expect(fake.writeCalls).toHaveLength(0)
    expect(fake.recallCalls).toHaveLength(0)
    expect(fake.banks.size).toBe(0)

    const noConfirm = await call('memoryProviders.confirmMigration', {
      providerId: 'fake-mem',
      bots: [{ botId: 'bot-a', previewToken: preview.bots[0].previewToken! }]
    })
    expectFail(noConfirm)
    expect(fake.writeCalls).toHaveLength(0)

    const confirmA = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-a', previewToken: preview.bots[0].previewToken! }]
      })
    )
    expect(confirmA.summary).toEqual({
      total: 1,
      migrated: 1,
      alreadyMigrated: 0,
      failed: 0,
      skipped: 0
    })
    expect(confirmA.results[0]).toMatchObject({
      botId: 'bot-a',
      status: 'migrated',
      filesImported: 2,
      recallVerification: { verified: true }
    })
    expect(fake.writeCalls.every((write) => write.botId === 'bot-a')).toBe(true)
    expect(fake.writeCalls[0].uri).toBe('native-memory/MEMORY.md')
    expect(
      fake.banks.get('bank-bot-a')?.some((entry) => entry.content.includes('ZEBRA-A-7f3a'))
    ).toBe(true)
    expect(JSON.stringify(fake.banks.get('bank-bot-a'))).not.toContain('ZEBRA-B-9c2d')
    expect(fake.banks.get('bank-bot-b')).toBeUndefined()
    expect(fake.recallCalls.map((recall) => recall.botId)).toEqual(['bot-a'])
    expect(JSON.stringify(confirmA)).not.toContain('ZEBRA-')

    const confirmB = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-b', previewToken: preview.bots[1].previewToken! }]
      })
    )
    expect(confirmB.results[0].status).toBe('migrated')
    expect(JSON.stringify(fake.banks.get('bank-bot-b'))).toContain('ZEBRA-B-9c2d')
    expect(JSON.stringify(fake.banks.get('bank-bot-b'))).not.toContain('ZEBRA-A-7f3a')
    expect(fake.recallCalls.slice(0, 2)).toEqual([
      { botId: 'bot-a', query: 'alpha memories' },
      { botId: 'bot-b', query: 'beta memories' }
    ])
    expect(fake.recallCalls.some((recall) => recall.query.includes('ZEBRA'))).toBe(false)

    const recallA = expectResult<{ items: { content: string }[] }>(
      await call('memoryProviders.testRecall', {
        botId: 'bot-a',
        query: 'alpha memories',
        providerId: 'fake-mem'
      })
    )
    const recallAContent = recallA.items.map((item) => item.content).join('\n')
    expect(recallAContent).toContain('ZEBRA-A-7f3a')
    expect(recallAContent).not.toContain('ZEBRA-B-9c2d')
    const recallB = expectResult<{ items: { content: string }[] }>(
      await call('memoryProviders.testRecall', {
        botId: 'bot-b',
        query: 'beta memories',
        providerId: 'fake-mem'
      })
    )
    const recallBContent = recallB.items.map((item) => item.content).join('\n')
    expect(recallBContent).toContain('ZEBRA-B-9c2d')
    expect(recallBContent).not.toContain('ZEBRA-A-7f3a')
    const crossA = expectResult<{ items: unknown[] }>(
      await call('memoryProviders.testRecall', {
        botId: 'bot-a',
        query: 'beta memories',
        providerId: 'fake-mem'
      })
    )
    expect(crossA.items).toEqual([])
    const crossB = expectResult<{ items: unknown[] }>(
      await call('memoryProviders.testRecall', {
        botId: 'bot-b',
        query: 'alpha memories',
        providerId: 'fake-mem'
      })
    )
    expect(crossB.items).toEqual([])
    expect(fake.recallCalls.slice(-4)).toEqual([
      { botId: 'bot-a', query: 'alpha memories' },
      { botId: 'bot-b', query: 'beta memories' },
      { botId: 'bot-a', query: 'beta memories' },
      { botId: 'bot-b', query: 'alpha memories' }
    ])

    expect(await snapshotFiles(botsRoot)).toEqual(before)
    expect(botsList[0].nativeMemory).toBeUndefined()
    expect(botsList[0].externalMemory?.on).toBe(true)
    expect(botsList[1].externalMemory?.on).toBe(true)
    expect(
      fake.writeCalls.every((write) => write.botId === 'bot-a' || write.botId === 'bot-b')
    ).toBe(true)
  })

  it('preview and cancel perform zero external writes', async () => {
    const bots = [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    const { call, fake } = await setup({ bots })
    const preview = expectResult<MemoryProviderMigrationPreviewResult>(
      await call('memoryProviders.previewMigration', {
        providerId: 'fake-mem',
        botIds: ['bot-a']
      })
    )
    const cancel = expectResult<{ providerId: string; cancelledBotIds: string[] }>(
      await call('memoryProviders.cancelMigration', {
        providerId: 'fake-mem',
        botIds: ['bot-a']
      })
    )
    expect(cancel).toEqual({ providerId: 'fake-mem', cancelledBotIds: ['bot-a'] })
    expect(fake.writeCalls).toHaveLength(0)
    expect(fake.recallCalls).toHaveLength(0)
    expect(fake.banks.size).toBe(0)
    const stale = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-a', previewToken: preview.bots[0].previewToken! }]
      })
    )
    expect(stale.results[0]).toMatchObject({ status: 'failed', failureKind: 'stale_preview' })
    expect(fake.writeCalls).toHaveLength(0)
  })

  it('rejects stale, expired, unauthorized and provider-changed previews without provider writes', async () => {
    const bots = [
      makeBoundBot('bot-a', 'Bot Alpha', 'alpha'),
      makeBoundBot('bot-b', 'Bot Beta', 'beta'),
      makeBoundBot('bot-c', 'Bot Gamma', 'gamma'),
      makeBoundBot('bot-d', 'Bot Delta', 'delta'),
      makeBoundBot('bot-f', 'Bot Foxtrot', 'foxtrot'),
      makeBot({ id: 'bot-e', name: 'Bot Epsilon', folder: 'eps', folderWorkspaceId: 'ws-eps' })
    ]
    const { call, botsList, botsRoot, fake, memoryProviders } = await setup({ bots })
    const preview = async (botIds: string[]) =>
      expectResult<MemoryProviderMigrationPreviewResult>(
        await call('memoryProviders.previewMigration', { providerId: 'fake-mem', botIds })
      ).bots

    const [previewA, previewB] = await preview(['bot-a', 'bot-b'])
    await call('memoryProviders.updateAdminConfig', {
      providerId: 'fake-mem',
      adminConfig: { endpoint: 'https://changed.example.test' }
    })
    const staleB = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-b', previewToken: previewB.previewToken! }]
      })
    )
    expect(staleB.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'stale_preview'
    })
    expect(previewA.status).toBe('ready')

    await preview(['bot-c'])
    const wrongToken = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-c', previewToken: 'wrong-token' }]
      })
    )
    expect(wrongToken.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'stale_preview'
    })

    const [previewF] = await preview(['bot-f'])
    const botF = botsList.find((bot) => bot.id === 'bot-f')!
    await writeFile(
      join(botsRoot, botF.folder, 'MEMORY.md'),
      '# Native Memory\n- changed after preview\n'
    )
    const staleSource = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-f', previewToken: previewF.previewToken! }]
      })
    )
    expect(staleSource.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'stale_preview'
    })

    const [previewD] = await preview(['bot-d'])
    const record = await memoryProviders.configStore.getMigration('fake-mem', 'bot-d')
    await memoryProviders.configStore.setMigration('fake-mem', 'bot-d', {
      ...record!,
      expiresAt: 1
    })
    const expired = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-d', previewToken: previewD.previewToken! }]
      })
    )
    expect(expired.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'expired_preview'
    })

    const [previewE] = await preview(['bot-e'])
    expect(previewE).toMatchObject({
      botId: 'bot-e',
      status: 'blocked',
      authorized: false
    })
    expect(previewE.blockers).toContain('not_authorized')
    const unauthorized = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-e', previewToken: 'any-token' }]
      })
    )
    expect(unauthorized.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'not_authorized'
    })
    expect(fake.writeCalls).toHaveLength(0)
  })

  it('redacts provider errors, retries after a fresh preview, and reports unsupported providers', async () => {
    const bots = [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    const { call, fake } = await setup({ bots })
    const originalWrite = fake.provider.write
    fake.provider.write = async () => {
      throw new Error(`401 unauthorized root_key=${ADMIN_SECRET}`)
    }
    const first = expectResult<MemoryProviderMigrationPreviewResult>(
      await call('memoryProviders.previewMigration', { providerId: 'fake-mem', botIds: ['bot-a'] })
    )
    const failed = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-a', previewToken: first.bots[0].previewToken! }]
      })
    )
    expect(failed.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'invalid_credentials'
    })
    expect(failed.results[0].message).toContain('[redacted]')
    expect(JSON.stringify(failed)).not.toContain(ADMIN_SECRET)

    fake.provider.write = originalWrite
    const retryPreview = expectResult<MemoryProviderMigrationPreviewResult>(
      await call('memoryProviders.previewMigration', { providerId: 'fake-mem', botIds: ['bot-a'] })
    )
    expect(retryPreview.bots[0].status).toBe('ready')
    const retried = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-a', previewToken: retryPreview.bots[0].previewToken! }]
      })
    )
    expect(retried.results[0].status).toBe('migrated')

    const unsupportedBots = [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    const unsupportedSetup = await setup({
      bots: unsupportedBots,
      capabilities: { nativeMemoryMigration: false }
    })
    const preview = expectResult<MemoryProviderMigrationPreviewResult>(
      await unsupportedSetup.call('memoryProviders.previewMigration', {
        providerId: 'fake-mem',
        botIds: ['bot-a']
      })
    )
    expect(preview.supported).toBe(false)
    expect(preview.bots).toHaveLength(0)
    const confirm = await unsupportedSetup.call('memoryProviders.confirmMigration', {
      providerId: 'fake-mem',
      confirm: true,
      bots: [{ botId: 'bot-a', previewToken: 'token' }]
    })
    expect(expectFail(confirm)).toContain('does not support native memory migration')
    expect(unsupportedSetup.fake.writeCalls).toHaveLength(0)
  })

  it('rejects duplicate bot ids in one confirmation without provider writes', async () => {
    const bots = [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    const { call, fake } = await setup({ bots })
    const preview = expectResult<MemoryProviderMigrationPreviewResult>(
      await call('memoryProviders.previewMigration', { providerId: 'fake-mem', botIds: ['bot-a'] })
    )
    const duplicate = await call('memoryProviders.confirmMigration', {
      providerId: 'fake-mem',
      confirm: true,
      bots: [
        { botId: 'bot-a', previewToken: preview.bots[0].previewToken! },
        { botId: 'bot-a', previewToken: preview.bots[0].previewToken! }
      ]
    })
    expect(expectFail(duplicate)).toContain('Duplicate botId in migration confirmation')
    expect(fake.writeCalls).toHaveLength(0)
  })

  it('derives a topic-only query separately from expected markers and rejects echoes, short matches and misses', () => {
    const files = [
      { path: 'MEMORY.md', text: '# Alpha memories\n- alpha ZEBRA-A-7f3a\n- shared routine\n' }
    ]
    const topic = deriveRecallTopic(files)
    expect(topic).toBe('Alpha memories')
    expect(topic).not.toContain('ZEBRA')
    const markers = deriveRecallExpectedMarkers(files, topic)
    expect(markers).toContain('alpha ZEBRA-A-7f3a')
    expect(markers.join(' ')).not.toContain('Alpha memories')
    expect(verifyRecallMatchesMarkers([{ content: 'Alpha memories' }], markers)).toBe(false)
    expect(verifyRecallMatchesMarkers([{ content: 'alpha ZE' }], markers)).toBe(false)
    expect(verifyRecallMatchesMarkers([{ content: 'ok' }], markers)).toBe(false)
    expect(verifyRecallMatchesMarkers([{ content: 'unrelated text' }], markers)).toBe(false)
    expect(verifyRecallMatchesMarkers([], markers)).toBe(false)
    expect(verifyRecallMatchesMarkers([{ content: 'alpha ZEBRA-A-7f3a' }], markers)).toBe(true)
  })

  it('fails recall verification for topic echoes, unrelated short text and misses, then succeeds after restore', async () => {
    const bots = [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    const { call, fake } = await setup({
      bots,
      markers: { 'bot-a': 'alpha ZEBRA-A-7f3a' },
      topics: { 'bot-a': 'alpha memories' }
    })
    const originalRecall = fake.provider.recall
    const confirmOnce = async () => {
      const preview = expectResult<MemoryProviderMigrationPreviewResult>(
        await call('memoryProviders.previewMigration', {
          providerId: 'fake-mem',
          botIds: ['bot-a']
        })
      )
      expect(preview.bots[0].status).toBe('ready')
      const confirm = expectResult<MemoryProviderMigrationConfirmResult>(
        await call('memoryProviders.confirmMigration', {
          providerId: 'fake-mem',
          confirm: true,
          bots: [{ botId: 'bot-a', previewToken: preview.bots[0].previewToken! }]
        })
      )
      return confirm.results[0]
    }
    fake.provider.recall = async () => ({
      items: [{ id: 'echo', content: 'alpha memories', score: 1 }],
      formattedContext: 'alpha memories'
    })
    expect(await confirmOnce()).toMatchObject({
      status: 'failed',
      failureKind: 'recall_unverified',
      recallVerification: { verified: false }
    })
    fake.provider.recall = async () => ({
      items: [{ id: 'short', content: 'alpha ZE', score: 1 }],
      formattedContext: 'alpha ZE'
    })
    expect(await confirmOnce()).toMatchObject({
      status: 'failed',
      failureKind: 'recall_unverified',
      recallVerification: { verified: false }
    })
    fake.provider.recall = async () => ({
      items: [{ id: 'unrelated', content: 'ok', score: 1 }],
      formattedContext: 'ok'
    })
    expect(await confirmOnce()).toMatchObject({
      status: 'failed',
      failureKind: 'recall_unverified',
      recallVerification: { verified: false }
    })
    fake.provider.recall = async () => ({ items: [], formattedContext: '' })
    expect(await confirmOnce()).toMatchObject({
      status: 'failed',
      failureKind: 'recall_unverified',
      recallVerification: { verified: false }
    })
    fake.provider.recall = originalRecall
    expect(await confirmOnce()).toMatchObject({ status: 'migrated' })
  })

  it('rejects headingless list and truncated first lines when the query would contain the marker', () => {
    const listOnly = [{ path: 'MEMORY.md', text: '- alpha ZEBRA-A-7f3a\n' }]
    const listTopic = deriveRecallTopic(listOnly)
    expect(listTopic).not.toContain('ZEBRA')
    const listMarkers = deriveRecallExpectedMarkers(listOnly, listTopic)
    expect(listMarkers.some((marker) => listTopic.includes(marker))).toBe(false)
    expect(verifyRecallMatchesMarkers([{ content: '- alpha ZEBRA-A-7f3a' }], listMarkers)).toBe(
      false
    )

    const longLine = `alpha ZEBRA-LONG-9c2d ${'x'.repeat(150)}`
    const longFiles = [{ path: 'MEMORY.md', text: `${longLine}\n` }]
    const longTopic = deriveRecallTopic(longFiles)
    expect(longTopic.length).toBeLessThanOrEqual(120)
    const longMarkers = deriveRecallExpectedMarkers(longFiles, longTopic)
    expect(longMarkers.some((marker) => longTopic.includes(marker))).toBe(false)
    expect(verifyRecallMatchesMarkers([{ content: longTopic }], longMarkers)).toBe(false)
    expect(verifyRecallMatchesMarkers([{ content: longLine }], longMarkers)).toBe(false)

    const independent = [
      {
        path: 'MEMORY.md',
        text: '- alpha ZEBRA-A-7f3a\nindependent body sentence for recall\n'
      }
    ]
    const independentTopic = deriveRecallTopic(independent)
    expect(independentTopic).toBe('independent body sentence for recall')
    expect(independentTopic).not.toContain('ZEBRA')
    const independentMarkers = deriveRecallExpectedMarkers(independent, independentTopic)
    expect(independentMarkers).toContain('alpha ZEBRA-A-7f3a')
    expect(independentMarkers.some((marker) => independentTopic.includes(marker))).toBe(false)
    expect(
      verifyRecallMatchesMarkers(
        [{ content: 'independent body sentence for recall' }],
        independentMarkers
      )
    ).toBe(false)
    expect(verifyRecallMatchesMarkers([{ content: independent[0].text }], independentMarkers)).toBe(
      true
    )
  })

  it('fails headingless bullet recall echoes and verifies an independent body line', async () => {
    const bulletOnly = [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    const bulletSetup = await setup({ bots: bulletOnly })
    await writeFile(join(bulletSetup.botsRoot, 'alpha', 'MEMORY.md'), '- alpha ZEBRA-A-7f3a\n')
    await rm(join(bulletSetup.botsRoot, 'alpha', 'memory'), { recursive: true, force: true })
    const bulletPreview = expectResult<MemoryProviderMigrationPreviewResult>(
      await bulletSetup.call('memoryProviders.previewMigration', {
        providerId: 'fake-mem',
        botIds: ['bot-a']
      })
    )
    const bulletConfirm = expectResult<MemoryProviderMigrationConfirmResult>(
      await bulletSetup.call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-a', previewToken: bulletPreview.bots[0].previewToken! }]
      })
    )
    expect(bulletConfirm.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'recall_unverified',
      recallVerification: { verified: false }
    })
    expect(bulletSetup.fake.recallCalls).toHaveLength(0)
    expect(
      (await bulletSetup.memoryProviders.configStore.getMigration('fake-mem', 'bot-a'))?.status
    ).toBe('failed')

    const mixed = [makeBoundBot('bot-b', 'Bot Beta', 'beta')]
    const mixedSetup = await setup({ bots: mixed })
    await writeFile(
      join(mixedSetup.botsRoot, 'beta', 'MEMORY.md'),
      '- alpha ZEBRA-A-7f3a\nindependent body sentence for recall\n'
    )
    await rm(join(mixedSetup.botsRoot, 'beta', 'memory'), { recursive: true, force: true })
    const previewOnce = async () =>
      expectResult<MemoryProviderMigrationPreviewResult>(
        await mixedSetup.call('memoryProviders.previewMigration', {
          providerId: 'fake-mem',
          botIds: ['bot-b']
        })
      ).bots[0].previewToken!
    const confirmOnce = async (previewToken: string) =>
      expectResult<MemoryProviderMigrationConfirmResult>(
        await mixedSetup.call('memoryProviders.confirmMigration', {
          providerId: 'fake-mem',
          confirm: true,
          bots: [{ botId: 'bot-b', previewToken }]
        })
      ).results[0]
    const originalRecall = mixedSetup.fake.provider.recall
    mixedSetup.fake.provider.recall = async (input) => ({
      items: [{ id: 'echo', content: input.query, score: 1 }],
      formattedContext: input.query
    })
    expect(await confirmOnce(await previewOnce())).toMatchObject({
      status: 'failed',
      failureKind: 'recall_unverified'
    })
    mixedSetup.fake.provider.recall = originalRecall
    const token = await previewOnce()
    const migrated = await confirmOnce(token)
    expect(migrated).toMatchObject({ status: 'migrated' })
    expect(mixedSetup.fake.recallCalls.at(-1)?.query).toBe('independent body sentence for recall')
    expect(mixedSetup.fake.recallCalls.at(-1)?.query).not.toContain('ZEBRA')
  })
})
