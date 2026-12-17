import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type {
  MemoryProviderMigrationConfirmResult,
  MemoryProviderMigrationPreviewResult
} from '../../../../shared/memory-providers'
import {
  ADMIN_SECRET,
  expectResult,
  installFakeEncryptedSecretStore,
  makeBot,
  makeBotHome,
  makeFakeProvider,
  makeHarness,
  seedAdminConfig,
  seedBotBinding
} from './memory-providers-test-harness'

describe('ORCA-39/40 migration preview token and target integrity', () => {
  const tempDirs: string[] = []
  let resetStore: (() => void) | null = null

  afterEach(async () => {
    resetStore?.()
    resetStore = null
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  const makeBoundBot = (id: string, name: string, folder: string, providerId = 'fake-mem'): Bot =>
    makeBot({
      id,
      name,
      folder,
      folderWorkspaceId: `ws-${id}`,
      externalMemory: { on: true, providerId, botConfig: { bank_id: `bank-${id}` } }
    })

  const setup = async (options: { bots: Bot[]; topics?: Record<string, string> }) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-migration-integrity-'))
    tempDirs.push(dir)
    const botsRoot = join(dir, 'bots')
    await mkdir(botsRoot, { recursive: true })
    resetStore = installFakeEncryptedSecretStore()
    const harness = makeHarness(dir, options.bots, botsRoot)
    const fake = makeFakeProvider({ capabilities: { nativeMemoryMigration: true } })
    harness.memoryProviders.registry.registerProvider(fake.provider)
    await seedAdminConfig(harness.call)
    for (const bot of options.bots) {
      if (bot.externalMemory?.on) {
        await seedBotBinding(harness.memoryProviders, options.bots, bot.id)
      }
      await makeBotHome(
        botsRoot,
        bot,
        `${bot.id} marker ZEBRA-${bot.id}`,
        options.topics?.[bot.id] ?? `${bot.id} memories`
      )
    }
    return { ...harness, dir, botsRoot, fake }
  }

  const previewBots = async (
    call: ReturnType<typeof makeHarness>['call'],
    botIds: string[]
  ): Promise<MemoryProviderMigrationPreviewResult> =>
    expectResult<MemoryProviderMigrationPreviewResult>(
      await call('memoryProviders.previewMigration', { providerId: 'fake-mem', botIds })
    )

  const confirmBots = async (
    call: ReturnType<typeof makeHarness>['call'],
    bots: { botId: string; previewToken: string }[]
  ): Promise<MemoryProviderMigrationConfirmResult> =>
    expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots
      })
    )

  it('consumes a preview token atomically so concurrent confirmations write once', async () => {
    const { call, fake, memoryProviders } = await setup({
      bots: [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    })
    const preview = await previewBots(call, ['bot-a'])
    const previewToken = preview.bots[0].previewToken!
    let startedWrites = 0
    let releaseFirst!: () => void
    const firstWriteStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let releaseGate!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    let signalSecondWrite!: () => void
    const secondWriteSeen = new Promise<void>((resolve) => {
      signalSecondWrite = resolve
    })
    const originalWrite = fake.provider.write
    fake.provider.write = async (input) => {
      startedWrites += 1
      if (startedWrites === 1) {
        releaseFirst()
      } else {
        signalSecondWrite()
      }
      await gate
      return originalWrite(input)
    }
    const confirm = () => confirmBots(call, [{ botId: 'bot-a', previewToken }])
    const firstPromise = confirm()
    await firstWriteStarted
    const secondPromise = confirm()
    const outcome = await Promise.race([
      secondPromise.then((response) => ({ kind: 'result' as const, response })),
      secondWriteSeen.then(() => ({ kind: 'write' as const }))
    ])
    releaseGate()
    const first = await firstPromise
    const second = await secondPromise
    expect(outcome.kind).toBe('result')
    expect(first.results[0]).toMatchObject({ botId: 'bot-a', status: 'migrated' })
    expect(second.results[0]).toMatchObject({
      botId: 'bot-a',
      status: 'failed',
      failureKind: 'stale_preview'
    })
    expect(startedWrites).toBe(2)
    expect(fake.writeCalls).toHaveLength(2)
    expect((await memoryProviders.configStore.getMigration('fake-mem', 'bot-a'))?.status).toBe(
      'completed'
    )
  })

  it('rejects old, expired, unauthorized and cancelled tokens without mutating records', async () => {
    const bots = [
      makeBoundBot('bot-a', 'Bot Alpha', 'alpha'),
      makeBoundBot('bot-b', 'Bot Beta', 'beta'),
      makeBoundBot('bot-c', 'Bot Gamma', 'gamma'),
      makeBoundBot('bot-d', 'Bot Delta', 'delta')
    ]
    const { call, fake, botsList, memoryProviders } = await setup({ bots })
    const firstPreview = await previewBots(call, ['bot-a'])
    const secondPreview = await previewBots(call, ['bot-a'])
    const newRecord = await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')
    const oldA = await confirmBots(call, [
      { botId: 'bot-a', previewToken: firstPreview.bots[0].previewToken! }
    ])
    expect(oldA.results[0]).toMatchObject({ status: 'failed', failureKind: 'stale_preview' })
    expect(await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')).toEqual(newRecord)
    const freshA = await confirmBots(call, [
      { botId: 'bot-a', previewToken: secondPreview.bots[0].previewToken! }
    ])
    expect(freshA.results[0].status).toBe('migrated')
    const completedA = await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')
    const completedRetry = await confirmBots(call, [
      { botId: 'bot-a', previewToken: secondPreview.bots[0].previewToken! }
    ])
    expect(completedRetry.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'stale_preview'
    })
    expect(await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')).toEqual(completedA)

    const previewB = await previewBots(call, ['bot-b'])
    const recordB = await memoryProviders.configStore.getMigration('fake-mem', 'bot-b')
    await memoryProviders.configStore.setMigration('fake-mem', 'bot-b', {
      ...recordB!,
      expiresAt: 1
    })
    const expiredSnapshot = await memoryProviders.configStore.getMigration('fake-mem', 'bot-b')
    const expired = await confirmBots(call, [
      { botId: 'bot-b', previewToken: previewB.bots[0].previewToken! }
    ])
    expect(expired.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'expired_preview'
    })
    expect(await memoryProviders.configStore.getMigration('fake-mem', 'bot-b')).toEqual(
      expiredSnapshot
    )

    const previewC = await previewBots(call, ['bot-c'])
    const previewSnapshotC = await memoryProviders.configStore.getMigration('fake-mem', 'bot-c')
    const idxC = botsList.findIndex((bot) => bot.id === 'bot-c')
    botsList[idxC] = {
      ...botsList[idxC],
      externalMemory: { on: false, providerId: 'fake-mem', botConfig: { bank_id: 'bank-bot-c' } }
    }
    const unauthorized = await confirmBots(call, [
      { botId: 'bot-c', previewToken: previewC.bots[0].previewToken! }
    ])
    expect(unauthorized.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'not_authorized'
    })
    expect(await memoryProviders.configStore.getMigration('fake-mem', 'bot-c')).toEqual(
      previewSnapshotC
    )

    const previewD = await previewBots(call, ['bot-d'])
    await call('memoryProviders.cancelMigration', { providerId: 'fake-mem', botIds: ['bot-d'] })
    const cancelledSnapshot = await memoryProviders.configStore.getMigration('fake-mem', 'bot-d')
    expect(cancelledSnapshot?.status).toBe('cancelled')
    const cancelled = await confirmBots(call, [
      { botId: 'bot-d', previewToken: previewD.bots[0].previewToken! }
    ])
    expect(cancelled.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'stale_preview'
    })
    expect(await memoryProviders.configStore.getMigration('fake-mem', 'bot-d')).toEqual(
      cancelledSnapshot
    )
    expect(fake.writeCalls.every((write) => write.botId === 'bot-a')).toBe(true)
    expect(fake.writeCalls).toHaveLength(2)
  })

  it('revalidates latest bot authorization, target bank and source during a batch', async () => {
    const bots = [
      makeBoundBot('bot-a', 'Bot Alpha', 'alpha'),
      makeBoundBot('bot-b', 'Bot Beta', 'beta'),
      makeBoundBot('bot-c', 'Bot Gamma', 'gamma'),
      makeBoundBot('bot-d', 'Bot Delta', 'delta')
    ]
    const { call, fake, botsList, botsRoot, memoryProviders } = await setup({ bots })
    const preview = await previewBots(call, ['bot-a', 'bot-b', 'bot-c', 'bot-d'])
    const tokens = preview.bots.map((bot) => ({
      botId: bot.botId,
      previewToken: bot.previewToken!
    }))
    const originalWrite = fake.provider.write
    let mutated = false
    fake.provider.write = async (input) => {
      if (!mutated && input.ctx.botId === 'bot-a') {
        mutated = true
        const idxB = botsList.findIndex((bot) => bot.id === 'bot-b')
        botsList[idxB] = {
          ...botsList[idxB],
          externalMemory: { ...botsList[idxB].externalMemory!, on: false }
        }
        const idxC = botsList.findIndex((bot) => bot.id === 'bot-c')
        botsList[idxC] = {
          ...botsList[idxC],
          externalMemory: {
            ...botsList[idxC].externalMemory!,
            botConfig: { bank_id: 'bank-bot-c-switched' }
          }
        }
        await writeFile(
          join(botsRoot, 'delta', 'MEMORY.md'),
          '# bot-d memories\n- changed after preview\n'
        )
      }
      return originalWrite(input)
    }
    const result = await confirmBots(call, tokens)
    expect(result.results.map((entry) => [entry.botId, entry.status, entry.failureKind])).toEqual([
      ['bot-a', 'migrated', undefined],
      ['bot-b', 'failed', 'not_authorized'],
      ['bot-c', 'failed', 'stale_preview'],
      ['bot-d', 'failed', 'stale_preview']
    ])
    expect(fake.writeCalls).toHaveLength(2)
    expect(fake.writeCalls.every((write) => write.botId === 'bot-a')).toBe(true)
    for (const botId of ['bot-b', 'bot-c', 'bot-d']) {
      const record = await memoryProviders.configStore.getMigration('fake-mem', botId)
      expect(record?.status).toBe('previewed')
      expect(record?.confirmed).not.toBe(true)
    }
  })

  it('stops remaining file writes when authorization or target bank changes mid-bot', async () => {
    const bots = [
      makeBoundBot('bot-a', 'Bot Alpha', 'alpha'),
      makeBoundBot('bot-b', 'Bot Beta', 'beta')
    ]
    const { call, fake, botsList } = await setup({ bots })
    const preview = await previewBots(call, ['bot-a', 'bot-b'])
    const tokens = preview.bots.map((bot) => ({
      botId: bot.botId,
      previewToken: bot.previewToken!
    }))
    const originalWrite = fake.provider.write
    const mutated = new Set<string>()
    fake.provider.write = async (input) => {
      const botId = input.ctx.botId
      if (!mutated.has(botId)) {
        mutated.add(botId)
        const idx = botsList.findIndex((bot) => bot.id === botId)
        botsList[idx] = {
          ...botsList[idx],
          externalMemory:
            botId === 'bot-a'
              ? { ...botsList[idx].externalMemory!, on: false }
              : {
                  ...botsList[idx].externalMemory!,
                  botConfig: { bank_id: 'bank-bot-b-switched' }
                }
        }
      }
      return originalWrite(input)
    }
    const result = await confirmBots(call, tokens)
    expect(result.results.map((entry) => [entry.botId, entry.status, entry.failureKind])).toEqual([
      ['bot-a', 'failed', 'not_authorized'],
      ['bot-b', 'failed', 'stale_preview']
    ])
    expect(fake.writeCalls.map((write) => [write.botId, write.uri])).toEqual([
      ['bot-a', 'native-memory/MEMORY.md'],
      ['bot-b', 'native-memory/MEMORY.md']
    ])
    expect(fake.banks.get('bank-bot-a')).toHaveLength(1)
    expect(fake.banks.get('bank-bot-b')).toHaveLength(1)
    expect(fake.banks.get('bank-bot-b-switched')).toBeUndefined()
  })

  it('detects credential value rotation without persisting recoverable secrets', async () => {
    const { call, fake, memoryProviders } = await setup({
      bots: [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    })
    const preview = await previewBots(call, ['bot-a'])
    const previewToken = preview.bots[0].previewToken!
    const record = await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')
    expect(record?.targetFingerprint).toMatch(/^[0-9a-f]{64}$/)
    await memoryProviders.credentialStore.setAdminSecrets('fake-mem', {
      root_key: 'rotated-root-secret-456'
    })
    const rotatedAdmin = await confirmBots(call, [{ botId: 'bot-a', previewToken }])
    expect(rotatedAdmin.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'stale_preview'
    })
    expect(fake.writeCalls).toHaveLength(0)
    expect(await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')).toEqual(record)

    const freshPreview = await previewBots(call, ['bot-a'])
    const freshRecord = await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')
    await memoryProviders.credentialStore.setBotSecrets('bot-a', 'fake-mem', {
      bot_key: 'bot-key-bot-a-rotated'
    })
    const rotatedBot = await confirmBots(call, [
      { botId: 'bot-a', previewToken: freshPreview.bots[0].previewToken! }
    ])
    expect(rotatedBot.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'stale_preview'
    })
    expect(fake.writeCalls).toHaveLength(0)
    expect(await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')).toEqual(freshRecord)
    const configRaw = await readFile(memoryProviders.configStore.path, 'utf8')
    expect(configRaw).not.toContain(ADMIN_SECRET)
    expect(configRaw).not.toContain('rotated-root-secret-456')
    expect(configRaw).not.toContain('bot-key-bot-a-secret')
    expect(configRaw).not.toContain('bot-key-bot-a-rotated')
  })

  it('does not treat path resolution failures as contained and blocks unreadable sources', async () => {
    const { call, fake, botsRoot, memoryProviders } = await setup({
      bots: [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    })
    expect(await memoryProviders.isBotFolderContained({ folder: 'does-not-exist' })).toBe(false)
    expect(await memoryProviders.isBotFolderContained({ folder: 'alpha' })).toBe(true)
    await rm(join(botsRoot, 'alpha'), { recursive: true, force: true })
    expect(await memoryProviders.isBotFolderContained({ folder: 'alpha' })).toBe(false)
    const preview = await previewBots(call, ['bot-a'])
    expect(preview.bots[0]).toMatchObject({ status: 'blocked', authorized: true })
    expect(preview.bots[0].blockers).toContain('source_unreadable')
    expect(fake.writeCalls).toHaveLength(0)
  })

  it('cancels only the requested preview scope and keeps other bots confirmable', async () => {
    const bots = [
      makeBoundBot('bot-a', 'Bot Alpha', 'alpha'),
      makeBoundBot('bot-b', 'Bot Beta', 'beta')
    ]
    const { call, fake, memoryProviders } = await setup({ bots })
    const preview = await previewBots(call, ['bot-a', 'bot-b'])
    const [tokenA, tokenB] = preview.bots.map((bot) => bot.previewToken!)
    const cancel = expectResult<{ providerId: string; cancelledBotIds: string[] }>(
      await call('memoryProviders.cancelMigration', {
        providerId: 'fake-mem',
        botIds: ['bot-a']
      })
    )
    expect(cancel).toEqual({ providerId: 'fake-mem', cancelledBotIds: ['bot-a'] })
    expect((await memoryProviders.configStore.getMigration('fake-mem', 'bot-b'))?.status).toBe(
      'previewed'
    )
    const confirmB = await confirmBots(call, [{ botId: 'bot-b', previewToken: tokenB }])
    expect(confirmB.results[0].status).toBe('migrated')
    const confirmA = await confirmBots(call, [{ botId: 'bot-a', previewToken: tokenA }])
    expect(confirmA.results[0]).toMatchObject({ status: 'failed', failureKind: 'stale_preview' })
    expect(fake.writeCalls.every((write) => write.botId === 'bot-b')).toBe(true)
    expect(fake.writeCalls).toHaveLength(2)
  })

  it('stops writing when the bot disappears after the first file write', async () => {
    const { call, fake, botsList, memoryProviders } = await setup({
      bots: [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    })
    const preview = await previewBots(call, ['bot-a'])
    const originalWrite = fake.provider.write
    let removed = false
    fake.provider.write = async (input) => {
      const result = await originalWrite(input)
      if (!removed && input.ctx.botId === 'bot-a') {
        removed = true
        const index = botsList.findIndex((bot) => bot.id === 'bot-a')
        botsList.splice(index, 1)
      }
      return result
    }
    const result = await confirmBots(call, [
      { botId: 'bot-a', previewToken: preview.bots[0].previewToken! }
    ])
    expect(result.results[0]).toMatchObject({
      botId: 'bot-a',
      status: 'failed',
      failureKind: 'not_authorized'
    })
    expect(fake.writeCalls.map((write) => write.uri)).toEqual(['native-memory/MEMORY.md'])
    expect(fake.recallCalls).toHaveLength(0)
    const record = await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')
    expect(record?.status).toBe('failed')
    expect(record?.confirmed).not.toBe(true)
  })

  it('fails without completing when a bot is removed or revoked during recall', async () => {
    const bots = [
      makeBoundBot('bot-del', 'Bot Delete', 'delete'),
      makeBoundBot('bot-rev', 'Bot Revoke', 'revoke')
    ]
    const { call, fake, botsList, memoryProviders } = await setup({ bots })
    const preview = await previewBots(call, ['bot-del', 'bot-rev'])
    const tokens = preview.bots.map((bot) => ({
      botId: bot.botId,
      previewToken: bot.previewToken!
    }))
    const originalRecall = fake.provider.recall
    fake.provider.recall = async (input) => {
      const result = await originalRecall(input)
      if (input.ctx.botId === 'bot-del') {
        const index = botsList.findIndex((bot) => bot.id === 'bot-del')
        botsList.splice(index, 1)
      }
      if (input.ctx.botId === 'bot-rev') {
        const index = botsList.findIndex((bot) => bot.id === 'bot-rev')
        botsList[index] = {
          ...botsList[index],
          externalMemory: { ...botsList[index].externalMemory!, on: false }
        }
      }
      return result
    }
    const result = await confirmBots(call, tokens)
    expect(result.results.map((entry) => [entry.botId, entry.status, entry.failureKind])).toEqual([
      ['bot-del', 'failed', 'not_authorized'],
      ['bot-rev', 'failed', 'not_authorized']
    ])
    expect(fake.writeCalls).toHaveLength(4)
    for (const botId of ['bot-del', 'bot-rev']) {
      const record = await memoryProviders.configStore.getMigration('fake-mem', botId)
      expect(record?.status).toBe('failed')
      expect(record?.confirmed).not.toBe(true)
    }
  })
})
