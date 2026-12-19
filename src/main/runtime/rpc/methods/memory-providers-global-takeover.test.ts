import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../../../shared/bot-types'
import type {
  MemoryProviderGlobalTakeoverStatus,
  MemoryProviderMigrationConfirmResult,
  MemoryProviderMigrationPreviewResult
} from '../../../../shared/memory-providers'
import type { MemoryProviderCapabilities } from '../../../../shared/memory-providers/memory-provider-schemas'
import { localBotHomeFilesystem } from '../../../bots/bot-home'
import { EMPTY_BOT_LOOK, type BotLookState } from '../../../bots/bot-look-around-state'
import { readBotPreamble } from '../../../bots/bot-preamble'
import { BotTidyUpRunner } from '../../../bots/bot-memory-tidy-up-runner'
import type { BotTidyUpRunnerDeps } from '../../../bots/bot-memory-tidy-up-runner-deps'
import { tidyUpState } from '../../../bots/bot-memory-tidy-up'
import {
  defaultMemoryProviderConfigPath,
  MemoryProviderConfigStore
} from '../../../memory-providers/memory-provider-config-store'
import {
  expectFail,
  expectResult,
  installFakeEncryptedSecretStore,
  makeBot,
  makeBotHome,
  makeFakeProvider,
  makeHarness,
  seedAdminConfig,
  seedBotBinding,
  seedAdminConfig as seedAdmin
} from './memory-providers-test-harness'

function userMessage(text: string): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  }
}

const NIGHT = new Date(2026, 10, 29, 6, 30).getTime()

const unused = async (): Promise<never> => {
  throw new Error('not used')
}

describe('ORCA-41/42 global external memory takeover', () => {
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
    capabilities?: Partial<MemoryProviderCapabilities>
  }) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-takeover-'))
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
      await makeBotHome(botsRoot, bot, options.markers?.[bot.id] ?? `${bot.id} default marker`)
    }
    return { ...harness, dir, botsRoot, fake }
  }

  const makeBoundBot = (id: string, name: string, folder: string): Bot =>
    makeBot({
      id,
      name,
      folder,
      folderWorkspaceId: `ws-${id}`,
      externalMemory: { on: true, providerId: 'fake-mem', botConfig: { bank_id: `bank-${id}` } }
    })

  it('blocks global takeover after an unverified migration until the obligation is cancelled', async () => {
    const bots = [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    const { call, fake } = await setup({ bots, markers: { 'bot-a': 'alpha marker' } })
    fake.setRecallMatches(false)
    const preview = expectResult<MemoryProviderMigrationPreviewResult>(
      await call('memoryProviders.previewMigration', { providerId: 'fake-mem', botIds: ['bot-a'] })
    )
    const token = preview.bots[0].previewToken
    expect(token).toBeDefined()
    const confirm = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-a', previewToken: token }]
      })
    )
    expect(confirm.results[0]).toMatchObject({
      status: 'failed',
      failureKind: 'recall_unverified',
      recallVerification: { verified: false }
    })
    const blocked = expectResult<MemoryProviderGlobalTakeoverStatus>(
      await call('memoryProviders.getGlobalTakeover', {})
    )
    expect(blocked.canEnable).toBe(false)
    expect(blocked.bots[0]).toMatchObject({ ready: false, migration: 'failed' })
    expect(blocked.bots[0].blockers).toContain('migration_incomplete')
    expect(
      expectFail(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))
    ).toContain('requires every bot to be ready')

    const repreview = expectResult<MemoryProviderMigrationPreviewResult>(
      await call('memoryProviders.previewMigration', { providerId: 'fake-mem', botIds: ['bot-a'] })
    )
    expect(repreview.bots[0].previewToken).toBeDefined()
    const stillBlocked = expectResult<MemoryProviderGlobalTakeoverStatus>(
      await call('memoryProviders.getGlobalTakeover', {})
    )
    expect(stillBlocked.canEnable).toBe(false)
    expect(stillBlocked.bots[0].blockers).toContain('migration_incomplete')

    await call('memoryProviders.cancelMigration', { providerId: 'fake-mem' })
    const ready = expectResult<MemoryProviderGlobalTakeoverStatus>(
      await call('memoryProviders.getGlobalTakeover', {})
    )
    expect(ready.canEnable).toBe(true)
    expect(ready.bots[0].migration).toBe('cancelled')
  })

  it('rejects native memory writes when the bot native memory switch is off', async () => {
    const bots = [{ ...makeBoundBot('bot-a', 'Bot Alpha', 'alpha'), nativeMemory: { on: false } }]
    const { call, counters } = await setup({ bots, markers: { 'bot-a': 'alpha marker' } })

    for (const [method, params] of [
      ['bots.memory.forget', { botId: 'bot-a', fact: 'blocked fact' }],
      ['bots.memory.edit', { botId: 'bot-a', text: 'blocked edit' }],
      ['bots.memory.undo', { botId: 'bot-a', id: 'blocked-change' }]
    ] as const) {
      expect(expectFail(await call(method, params))).toContain('Native memory is disabled')
    }
    expect(counters).toEqual({ forget: 0, change: 0, undo: 0 })
  })

  it('requires every bot ready, then stops native memory while keeping external recall and files', async () => {
    const bots = [
      makeBoundBot('bot-a', 'Bot Alpha', 'alpha'),
      makeBoundBot('bot-b', 'Bot Beta', 'beta')
    ]
    const { call, botsRoot, dir, fake, memoryProviders, counters, botsList } = await setup({
      bots,
      markers: { 'bot-a': 'alpha NATIVE-A-1111', 'bot-b': 'beta NATIVE-B-2222' }
    })
    const homeA = join(botsRoot, 'alpha')
    const nativeEnabled = (bot: (typeof bots)[number]) =>
      memoryProviders.isNativeMemoryEnabledForBot(bot)
    const preamble = () =>
      readBotPreamble(localBotHomeFilesystem, bots[0], homeA, undefined, (entry) =>
        nativeEnabled({ ...bots[0], ...entry })
      )

    expect(await preamble()).toContain('NATIVE-A-1111')
    expectResult(await call('bots.memory.forget', { botId: 'bot-a', fact: 'some native fact' }))
    expect(counters.forget).toBe(1)

    const status = expectResult<MemoryProviderGlobalTakeoverStatus>(
      await call('memoryProviders.getGlobalTakeover', {})
    )
    expect(status).toMatchObject({ active: false, canEnable: true })
    expect(status.bots.map((bot) => bot.ready)).toEqual([true, true])

    expect(
      expectFail(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: false }))
    ).toContain('Explicit confirmation')
    expect(memoryProviders.isGlobalTakeoverActiveSync()).toBe(false)

    const enabled = expectResult<MemoryProviderGlobalTakeoverStatus>(
      await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true })
    )
    expect(enabled.active).toBe(true)
    expect(enabled.activatedAt).toBeDefined()
    expect(
      new MemoryProviderConfigStore(defaultMemoryProviderConfigPath(dir)).isTakeoverActiveSync()
    ).toBe(true)
    expect(nativeEnabled(botsList[0])).toBe(false)
    expect(nativeEnabled(botsList[1])).toBe(false)
    const hidden = await preamble()
    expect(hidden).toContain('Soul of Bot Alpha')
    expect(hidden).not.toContain('NATIVE-A-1111')

    const recallA = await memoryProviders.coordinator.beforeTurnRecall({
      sessionId: 'session-a',
      workspaceId: 'folder:ws-bot-a',
      message: userMessage('what do you remember')
    })
    const recallB = await memoryProviders.coordinator.beforeTurnRecall({
      sessionId: 'session-b',
      workspaceId: 'folder:ws-bot-b',
      message: userMessage('what do you remember')
    })
    expect(recallA).toContain('[Orca: external memory (Fake Memory)]')
    expect(recallA).toContain('external:bot-a')
    expect(recallA).not.toContain('external:bot-b')
    expect(recallB).toContain('external:bot-b')
    expect(fake.beforeTurnCalls).toEqual(['bot-a', 'bot-b'])

    await memoryProviders.coordinator.afterTurnRetain({
      sessionId: 'session-a',
      workspaceId: 'folder:inactive-unused',
      turnId: 'turn-a',
      messages: [{ role: 'user', text: 'remember externally' }]
    })
    expect(fake.afterTurnCalls).toHaveLength(0)
    await memoryProviders.coordinator.afterTurnRetain({
      sessionId: 'session-a',
      workspaceId: 'folder:ws-bot-a',
      turnId: 'turn-a',
      messages: [{ role: 'user', text: 'remember externally' }]
    })
    expect(fake.afterTurnCalls).toEqual([{ botId: 'bot-a', turnId: 'turn-a', messageCount: 1 }])
    expect(counters.change).toBe(0)

    for (const [method, params] of [
      ['bots.memory.forget', { botId: 'bot-a', fact: 'blocked fact' }],
      ['bots.memory.edit', { botId: 'bot-a', text: 'blocked edit' }],
      ['bots.memory.undo', { botId: 'bot-a', id: 'blocked-change' }]
    ] as const) {
      expect(expectFail(await call(method, params))).toContain('Native memory is disabled')
    }
    expect(counters).toEqual({ forget: 1, change: 0, undo: 0 })

    expectResult(
      await call('memoryProviders.setEnabled', { providerId: 'fake-mem', enabled: false })
    )
    expect(
      await memoryProviders.coordinator.beforeTurnRecall({
        sessionId: 'session-a',
        workspaceId: 'folder:ws-bot-a',
        message: userMessage('still there?')
      })
    ).toBeNull()
    expect(nativeEnabled(botsList[0])).toBe(false)
    expectResult(
      await call('memoryProviders.setEnabled', { providerId: 'fake-mem', enabled: true })
    )

    const { snapshotFiles } = await import('./memory-providers-test-harness')
    const before = await snapshotFiles(botsRoot)

    const disabled = expectResult<MemoryProviderGlobalTakeoverStatus>(
      await call('memoryProviders.setGlobalTakeover', { enabled: false, confirm: true })
    )
    expect(disabled.active).toBe(false)
    expect(
      new MemoryProviderConfigStore(defaultMemoryProviderConfigPath(dir)).isTakeoverActiveSync()
    ).toBe(false)
    expect(nativeEnabled(botsList[0])).toBe(true)
    expect(await preamble()).toContain('NATIVE-A-1111')
    expectResult(await call('bots.memory.forget', { botId: 'bot-a', fact: 'native fact after' }))
    expect(counters.forget).toBe(2)
    expect(await snapshotFiles(botsRoot)).toEqual(before)
  })

  it('allows takeover after a confirmed migration and still recalls migrated content', async () => {
    const bots = [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    const { call, botsRoot, memoryProviders } = await setup({
      bots,
      markers: { 'bot-a': 'alpha NATIVE-MIGRATE-3333' }
    })
    const preview = expectResult<MemoryProviderMigrationPreviewResult>(
      await call('memoryProviders.previewMigration', { providerId: 'fake-mem', botIds: ['bot-a'] })
    )
    const confirm = expectResult<MemoryProviderMigrationConfirmResult>(
      await call('memoryProviders.confirmMigration', {
        providerId: 'fake-mem',
        confirm: true,
        bots: [{ botId: 'bot-a', previewToken: preview.bots[0].previewToken ?? '' }]
      })
    )
    expect(confirm.results[0].status).toBe('migrated')
    const { snapshotFiles } = await import('./memory-providers-test-harness')
    const before = await snapshotFiles(botsRoot)

    const status = expectResult<MemoryProviderGlobalTakeoverStatus>(
      await call('memoryProviders.getGlobalTakeover', {})
    )
    expect(status.canEnable).toBe(true)
    expect(status.bots[0].migration).toBe('completed')
    expectResult(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))

    const recall = await memoryProviders.coordinator.beforeTurnRecall({
      sessionId: 'session-a',
      workspaceId: 'folder:ws-bot-a',
      message: userMessage('what do you remember')
    })
    expect(recall).toContain('[Orca: external memory (Fake Memory)]')
    expect(recall).toContain('alpha NATIVE-MIGRATE-3333')
    expect(await snapshotFiles(botsRoot)).toEqual(before)
  })

  it('refuses global takeover when any bot or the whole bot list is not ready', async () => {
    const bots = [
      makeBoundBot('bot-a', 'Bot Alpha', 'alpha'),
      makeBot({
        id: 'bot-b',
        name: 'Bot Beta',
        folder: 'beta',
        folderWorkspaceId: 'ws-bot-b'
      })
    ]
    const { call, botsRoot } = await setup({ bots })
    const status = expectResult<MemoryProviderGlobalTakeoverStatus>(
      await call('memoryProviders.getGlobalTakeover', {})
    )
    expect(status.canEnable).toBe(false)
    expect(status.bots[1].ready).toBe(false)
    expect(status.bots[1].blockers).toContain('not_authorized')
    expect(
      expectFail(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))
    ).toContain('requires every bot to be ready')
    expect(
      await readBotPreamble(localBotHomeFilesystem, bots[0], join(botsRoot, 'alpha'))
    ).toContain('bot-a default marker')

    const emptyDir = await mkdtemp(join(tmpdir(), 'orca-mem-empty-'))
    tempDirs.push(emptyDir)
    const emptyHarness = makeHarness(emptyDir, [])
    const emptyFake = makeFakeProvider()
    emptyHarness.memoryProviders.registry.registerProvider(emptyFake.provider)
    await seedAdmin(emptyHarness.call)
    const emptyStatus = expectResult<MemoryProviderGlobalTakeoverStatus>(
      await emptyHarness.call('memoryProviders.getGlobalTakeover', {})
    )
    expect(emptyStatus.canEnable).toBe(false)
    expect(emptyStatus.blockers).toContain('no_bots')
  })

  it('marks providers with automatic strategies off ready and blocks missing MCP paths', async () => {
    const bots = [
      makeBoundBot('bot-a', 'Bot Alpha', 'alpha'),
      makeBoundBot('bot-b', 'Bot Beta', 'beta')
    ]
    const harness = await setup({
      bots,
      capabilities: { autoInject: false, autoRetain: false }
    })
    const autoOff = expectResult<MemoryProviderGlobalTakeoverStatus>(
      await harness.call('memoryProviders.getGlobalTakeover', {})
    )
    expect(autoOff.canEnable).toBe(true)
    expect(autoOff.bots.map((bot) => bot.ready)).toEqual([true, true])

    harness.fake.provider.getSessionMcpConfig = async () => null
    const noPath = expectResult<MemoryProviderGlobalTakeoverStatus>(
      await harness.call('memoryProviders.getGlobalTakeover', {})
    )
    expect(noPath.canEnable).toBe(false)
    expect(noPath.bots.every((bot) => !bot.ready)).toBe(true)
    expect(noPath.bots[0].blockers).toContain('missing_session_mcp')
    expect(
      expectFail(
        await harness.call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true })
      )
    ).toContain('requires every bot to be ready')
    expect(harness.memoryProviders.isGlobalTakeoverActiveSync()).toBe(false)
    expect(harness.fake.writeCalls).toHaveLength(0)
  })

  it('gates native tidy-up before any session starts and restores it only after takeover is off', async () => {
    const bots = [makeBoundBot('bot-a', 'Bot Alpha', 'alpha')]
    const { call, memoryProviders } = await setup({ bots, markers: { 'bot-a': 'alpha marker' } })
    expectResult(await call('memoryProviders.setGlobalTakeover', { enabled: true, confirm: true }))

    const tidyBot = makeBot({
      id: 'bot-tidy',
      name: 'Tidy Bot',
      folder: 'tidy',
      folderWorkspaceId: 'ws-tidy',
      agent: 'codex'
    })
    const states = new Map<string, BotLookState>()
    const ends = new Map<string, (end: { outcome: 'failure'; message: string }) => void>()
    let starts = 0
    const deps: BotTidyUpRunnerDeps = {
      bots: () => [tidyBot],
      store: {
        get: (botId) => states.get(botId) ?? EMPTY_BOT_LOOK,
        update: (botId, change) => {
          const { state, result } = change(states.get(botId) ?? EMPTY_BOT_LOOK)
          states.set(botId, state)
          return result
        }
      },
      newChats: async () => [{ title: null, lines: [{ by: 'owner', text: 'remember this' }] }],
      busy: () => false,
      memory: { change: unused, history: async () => [] },
      fs: {
        readText: async () => '',
        statFile: async () => null,
        writeText: unused,
        replaceText: unused,
        makeDirectory: unused
      },
      memoryFiles: async () => [],
      homeFolder: (bot) => `/homes/${bot.id}`,
      sessions: {
        startConversation: async (_bot, input) => {
          starts += 1
          input.beforeDelivery?.()
          return { sessionId: input.sessionId ?? '', clientMessageId: 'm', fingerprint: 'f' }
        },
        release: async () => {}
      },
      watchTurns: async () => ({
        next: (send) =>
          new Promise((resolve) =>
            ends.set(send.sessionId, (end) => {
              resolve(end)
            })
          ),
        dispose: () => {}
      }),
      stopTurn: async () => ({ outcome: 'accepted' }),
      turnRunning: () => false,
      noteTidied: () => {},
      turnOff: async () => {},
      power: {
        settled: () => true,
        checkFullWake: async () => true,
        suspends: () => 0,
        epoch: () => 0,
        awakeNow: () => 0,
        wallNow: () => 0,
        holdAwake: () => () => {}
      },
      now: () => NIGHT,
      isNativeMemoryEnabled: (bot) => memoryProviders.isNativeMemoryEnabledForBot(bot)
    }
    const runner = new BotTidyUpRunner(deps)
    expect(runner.tidyNow('bot-tidy')).toEqual({ refused: 'unsupported' })
    await runner.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(starts).toBe(0)
    expect(tidyUpState(states.get('bot-tidy') ?? {}).runs).toHaveLength(0)

    expectResult(await call('memoryProviders.setGlobalTakeover', { enabled: false, confirm: true }))
    expect(runner.tidyNow('bot-tidy')).toEqual({ started: true })
    for (let attempt = 0; attempt < 20 && ends.size === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(starts).toBe(1)
    expect(ends.size).toBeGreaterThan(0)
    const [sessionId, end] = [...ends.entries()][0]
    ends.delete(sessionId)
    end({ outcome: 'failure', message: '' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(tidyUpState(states.get('bot-tidy') ?? {}).runs).toHaveLength(1)
  })
})
