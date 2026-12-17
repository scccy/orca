import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type {
  MemoryProviderGlobalTakeoverStatus,
  MemoryProviderMigrationConfirmResult,
  MemoryProviderMigrationPreviewResult
} from '../../../../shared/memory-providers'
import type { MemoryProviderCapabilities } from '../../../../shared/memory-providers/memory-provider-schemas'
import { MemoryProviderConfigStore } from '../../../memory-providers/memory-provider-config-store'
import {
  expectFail,
  expectResult,
  installFakeEncryptedSecretStore,
  makeBot,
  makeBotHome,
  makeFakeProvider,
  makeHarness,
  seedAdminConfig,
  seedBotBinding
} from './memory-providers-test-harness'

function controlled(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function withBank(bot: Bot, bankId: string): Bot {
  if (!bot.externalMemory) {
    throw new Error('bot has no external memory binding')
  }
  return {
    ...bot,
    externalMemory: {
      ...bot.externalMemory,
      botConfig: { ...bot.externalMemory.botConfig, bank_id: bankId }
    }
  }
}

describe('ORCA-41/42 takeover review-fix integrity', () => {
  const tempDirs: string[] = []
  let resetStore: (() => void) | null = null

  afterEach(async () => {
    resetStore?.()
    resetStore = null
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  const setup = async (botIds: string[], markers: Record<string, string> = {}) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-takeover-integrity-'))
    tempDirs.push(dir)
    const botsRoot = join(dir, 'bots')
    await mkdir(botsRoot, { recursive: true })
    resetStore = installFakeEncryptedSecretStore()
    const bots: Bot[] = botIds.map((id) =>
      makeBot({
        id,
        name: `Bot ${id}`,
        folder: id,
        folderWorkspaceId: `ws-${id}`,
        externalMemory: { on: true, providerId: 'fake-mem', botConfig: { bank_id: `bank-${id}` } }
      })
    )
    const harness = makeHarness(dir, bots, botsRoot)
    const fake = makeFakeProvider({
      capabilities: { nativeMemoryMigration: true } satisfies Partial<MemoryProviderCapabilities>
    })
    harness.memoryProviders.registry.registerProvider(fake.provider)
    await seedAdminConfig(harness.call)
    for (const bot of bots) {
      await seedBotBinding(harness.memoryProviders, bots, bot.id)
      await makeBotHome(botsRoot, bot, markers[bot.id] ?? `${bot.id} marker`)
    }
    return { ...harness, dir, botsRoot, fake, bots }
  }

  const preview = async (call: ReturnType<typeof makeHarness>['call'], botId: string) =>
    expectResult<MemoryProviderMigrationPreviewResult>(
      await call('memoryProviders.previewMigration', {
        providerId: 'fake-mem',
        botIds: [botId]
      })
    )

  const confirm = (call: ReturnType<typeof makeHarness>['call'], botId: string, token: string) =>
    call('memoryProviders.confirmMigration', {
      providerId: 'fake-mem',
      confirm: true,
      bots: [{ botId, previewToken: token }]
    })

  const status = async (call: ReturnType<typeof makeHarness>['call']) =>
    expectResult<MemoryProviderGlobalTakeoverStatus>(
      await call('memoryProviders.getGlobalTakeover', {})
    )

  it('blocks takeover and preserves the claim while an in-flight migration write is paused', async () => {
    const { call, fake, memoryProviders } = await setup(['bot-a'])
    const originalWrite = fake.provider.write
    const writeStarted = controlled()
    const releaseWrite = controlled()
    fake.provider.write = async (input) => {
      writeStarted.resolve()
      await releaseWrite.promise
      return originalWrite(input)
    }
    const previewToken = expectResult<MemoryProviderMigrationPreviewResult>(
      await call('memoryProviders.previewMigration', {
        providerId: 'fake-mem',
        botIds: ['bot-a']
      })
    ).bots[0].previewToken
    const pendingConfirm = confirm(call, 'bot-a', previewToken ?? '')
    await writeStarted.promise

    const inFlight = await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')
    expect(inFlight).toMatchObject({ status: 'previewed' })
    expect(inFlight?.claimToken).toBeTruthy()
    const blocked = await status(call)
    expect(blocked.canEnable).toBe(false)
    expect(blocked.bots[0]).toMatchObject({ ready: false, migration: 'previewed' })
    expect(blocked.bots[0].blockers).toContain('migration_incomplete')
    expect(
      expectFail(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))
    ).toContain('requires every bot to be ready')

    await memoryProviders.configStore.setEnabled('fake-mem', false)
    const blockedPreview = await preview(call, 'bot-a')
    expect(blockedPreview.bots[0].status).toBe('blocked')
    const preservedClaim = await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')
    expect(preservedClaim).toMatchObject({ status: 'previewed', claimToken: inFlight?.claimToken })
    await memoryProviders.configStore.setEnabled('fake-mem', true)

    releaseWrite.resolve()
    const confirmResult = expectResult<MemoryProviderMigrationConfirmResult>(await pendingConfirm)
    expect(confirmResult.results[0]).toMatchObject({
      status: 'migrated',
      recallVerification: { verified: true }
    })
    const ready = await status(call)
    expect(ready.canEnable).toBe(true)
    expect(ready.bots[0]).toMatchObject({ migration: 'completed' })
    expectResult(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))
    expect((await status(call)).active).toBe(true)
  })

  it('does not clear a confirmed unfinished migration obligation on blocked or repeated previews', async () => {
    const { call, memoryProviders, bots } = await setup(['bot-a'])
    await memoryProviders.configStore.setMigration('fake-mem', 'bot-a', {
      status: 'previewed',
      confirmed: true,
      updatedAt: 1
    })
    const bot = bots[0]
    if (!bot) {
      throw new Error('missing bot-a')
    }
    const botDir = memoryProviders.botFolder(bot)
    await rm(botDir, { recursive: true, force: true })

    const blockedPreview = await preview(call, 'bot-a')
    expect(blockedPreview.bots[0].status).toBe('blocked')
    expect(blockedPreview.bots[0].blockers).toContain('source_unreadable')
    const preserved = await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')
    expect(preserved).toMatchObject({ status: 'previewed', confirmed: true })
    const blocked = await status(call)
    expect(blocked.canEnable).toBe(false)
    expect(blocked.bots[0].blockers).toContain('migration_incomplete')

    const cancelled = expectResult<{ cancelledBotIds: string[] }>(
      await call('memoryProviders.cancelMigration', { providerId: 'fake-mem', botIds: ['bot-a'] })
    )
    expect(cancelled.cancelledBotIds).toEqual(['bot-a'])
    expect(await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')).toMatchObject({
      status: 'cancelled'
    })
    const ready = await status(call)
    expect(ready.canEnable).toBe(true)
    expectResult(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))
    expect((await status(call)).active).toBe(true)
  })

  it('allows takeover with an unconfirmed pure preview without migration', async () => {
    const { call, memoryProviders } = await setup(['bot-a'])
    const readyPreview = await preview(call, 'bot-a')
    expect(readyPreview.bots[0]).toMatchObject({ status: 'ready' })
    expect(readyPreview.bots[0].previewToken).toBeDefined()
    const ready = await status(call)
    expect(ready.canEnable).toBe(true)
    expect(ready.bots[0]).toMatchObject({ migration: 'previewed' })
    expect(ready.bots[0].blockers).toEqual([])
    expectResult(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))
    expect((await status(call)).active).toBe(true)
    const cancelled = expectResult<{ cancelledBotIds: string[] }>(
      await call('memoryProviders.cancelMigration', { providerId: 'fake-mem', botIds: ['bot-a'] })
    )
    expect(cancelled.cancelledBotIds).toEqual(['bot-a'])
    expect(await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')).toMatchObject({
      status: 'cancelled'
    })
  })

  it('treats a completed migration to an old bank as unverified and lets the owner abandon it', async () => {
    const { call, memoryProviders, botsList } = await setup(['bot-a'])
    const readyPreview = await preview(call, 'bot-a')
    expectResult(await confirm(call, 'bot-a', readyPreview.bots[0].previewToken ?? ''))
    expect((await status(call)).canEnable).toBe(true)

    const botA = botsList[0]
    if (!botA) {
      throw new Error('missing bot-a')
    }
    botsList[0] = withBank(botA, 'bank-bot-a-new')
    const invalidated = await status(call)
    expect(invalidated.canEnable).toBe(false)
    expect(invalidated.bots[0]).toMatchObject({ ready: false, migration: 'completed' })
    expect(invalidated.bots[0].blockers).toContain('migration_incomplete')
    expect(
      expectFail(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))
    ).toContain('requires every bot to be ready')

    const cancelled = expectResult<{ cancelledBotIds: string[] }>(
      await call('memoryProviders.cancelMigration', { providerId: 'fake-mem', botIds: ['bot-a'] })
    )
    expect(cancelled.cancelledBotIds).toEqual(['bot-a'])
    expect(await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')).toMatchObject({
      status: 'cancelled'
    })
    expect((await status(call)).canEnable).toBe(true)
    expectResult(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))
    expect((await status(call)).active).toBe(true)
  })

  it('requires re-verification of a completed migration whose recall or fingerprint is not valid', async () => {
    const { call, memoryProviders, botsList } = await setup(['bot-a'])
    const readyPreview = await preview(call, 'bot-a')
    expectResult(await confirm(call, 'bot-a', readyPreview.bots[0].previewToken ?? ''))
    const completed = await memoryProviders.configStore.getMigration('fake-mem', 'bot-a')
    if (!completed) {
      throw new Error('expected completed migration record')
    }
    await memoryProviders.configStore.setMigration('fake-mem', 'bot-a', {
      ...completed,
      recallVerified: false,
      updatedAt: 1
    })
    const unverifiedRecall = await status(call)
    expect(unverifiedRecall.canEnable).toBe(false)
    expect(unverifiedRecall.bots[0].blockers).toContain('migration_incomplete')
    expect(
      expectFail(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))
    ).toContain('requires every bot to be ready')

    const oldFingerprint = await status(call)
    expect(oldFingerprint.bots[0].migration).toBe('completed')
    await memoryProviders.configStore.setMigration('fake-mem', 'bot-a', {
      ...completed,
      targetFingerprint: 'stale-target-fingerprint',
      updatedAt: 1
    })
    expect((await status(call)).canEnable).toBe(false)

    const botA = botsList[0]
    if (!botA) {
      throw new Error('missing bot-a')
    }
    botsList[0] = withBank(botA, 'bank-bot-a-reverified')
    const rePreview = await preview(call, 'bot-a')
    expect(rePreview.bots[0]).toMatchObject({ status: 'ready' })
    expect(rePreview.bots[0].previewToken).toBeDefined()
    const reVerified = expectResult<MemoryProviderMigrationConfirmResult>(
      await confirm(call, 'bot-a', rePreview.bots[0].previewToken ?? '')
    )
    expect(reVerified.results[0]).toMatchObject({
      status: 'migrated',
      recallVerification: { verified: true }
    })
    const verified = await status(call)
    expect(verified.canEnable).toBe(true)
    expect(verified.bots[0]).toMatchObject({ migration: 'completed' })
    expectResult(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))
    expect((await status(call)).active).toBe(true)
  })

  it('rejects takeover when a bot is revoked while readiness is being checked', async () => {
    const { call, fake, botsList, memoryProviders } = await setup(['bot-a', 'bot-b'])
    const originalGetMcp = fake.provider.getSessionMcpConfig
    if (!originalGetMcp) {
      throw new Error('fake provider has no MCP config')
    }
    const started = controlled()
    const release = controlled()
    let calls = 0
    fake.provider.getSessionMcpConfig = async (ctx, auth) => {
      calls += 1
      if (calls === 1) {
        started.resolve()
        await release.promise
      }
      return originalGetMcp(ctx, auth)
    }
    const pending = call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true })
    await started.promise
    const botB = botsList[1]
    if (!botB?.externalMemory) {
      throw new Error('missing bot-b binding')
    }
    botsList[1] = { ...botB, externalMemory: { ...botB.externalMemory, on: false } }
    release.resolve()
    expect(expectFail(await pending)).toContain('requires every bot to be ready')
    expect((await status(call)).active).toBe(false)
    const reloaded = new MemoryProviderConfigStore(memoryProviders.configStore.path)
    expect(reloaded.isTakeoverActiveSync()).toBe(false)
  })

  it('rejects takeover when a bot is added while readiness is being checked', async () => {
    const { call, fake, botsList } = await setup(['bot-a'])
    const originalGetMcp = fake.provider.getSessionMcpConfig
    if (!originalGetMcp) {
      throw new Error('fake provider has no MCP config')
    }
    const started = controlled()
    const release = controlled()
    let calls = 0
    fake.provider.getSessionMcpConfig = async (ctx, auth) => {
      calls += 1
      if (calls === 1) {
        started.resolve()
        await release.promise
      }
      return originalGetMcp(ctx, auth)
    }
    const pending = call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true })
    await started.promise
    botsList.push(
      makeBot({
        id: 'bot-new',
        name: 'Bot New',
        folder: 'new',
        folderWorkspaceId: 'ws-new',
        externalMemory: { on: false, providerId: null }
      })
    )
    release.resolve()
    expect(expectFail(await pending)).toContain('requires every bot to be ready')
    expect((await status(call)).active).toBe(false)
  })

  it('rejects takeover when migration state changes during readiness checks', async () => {
    const { call, fake, memoryProviders } = await setup(['bot-a', 'bot-b'])
    const originalGetMcp = fake.provider.getSessionMcpConfig
    if (!originalGetMcp) {
      throw new Error('fake provider has no MCP config')
    }
    const started = controlled()
    const release = controlled()
    let calls = 0
    fake.provider.getSessionMcpConfig = async (ctx, auth) => {
      calls += 1
      if (calls === 2) {
        started.resolve()
        await release.promise
      }
      return originalGetMcp(ctx, auth)
    }
    const pending = call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true })
    await started.promise
    await memoryProviders.configStore.setMigration('fake-mem', 'bot-a', {
      status: 'failed',
      message: 'changed during readiness check',
      updatedAt: 1
    })
    release.resolve()
    expect(expectFail(await pending)).toContain('requires every bot to be ready')
    const after = await status(call)
    expect(after.active).toBe(false)
    expect(after.canEnable).toBe(false)
    expect(after.bots[0]).toMatchObject({ migration: 'failed' })
  })
})
