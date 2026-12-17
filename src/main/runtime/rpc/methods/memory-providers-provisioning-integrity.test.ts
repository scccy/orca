import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import {
  expectOk,
  expectResult,
  installFakeEncryptedSecretStore,
  makeBot,
  makeFakeProvider,
  makeHarness,
  seedAdminConfig
} from './memory-providers-test-harness'

describe('memory provider bot provisioning integrity', () => {
  const tempDirs: string[] = []
  let resetStore: (() => void) | null = null

  afterEach(async () => {
    resetStore?.()
    resetStore = null
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  const setup = async (bots: Bot[]) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-provision-'))
    tempDirs.push(dir)
    resetStore = installFakeEncryptedSecretStore()
    const harness = makeHarness(dir, bots)
    const fake = makeFakeProvider()
    harness.memoryProviders.registry.registerProvider(fake.provider)
    await seedAdminConfig(harness.call)
    return { ...harness, dir, fake }
  }

  it('rejects duplicate unique config inside one authorized batch with immutable snapshots', async () => {
    const bots: Bot[] = [
      makeBot({
        id: 'bot-a',
        name: 'Bot Alpha',
        folder: 'alpha',
        folderWorkspaceId: 'ws-alpha',
        externalMemory: { on: true, providerId: 'fake-mem' }
      }),
      makeBot({
        id: 'bot-b',
        name: 'Bot Beta',
        folder: 'beta',
        folderWorkspaceId: 'ws-beta',
        externalMemory: { on: true, providerId: 'fake-mem' }
      })
    ]
    const { call, botsList, fake, memoryProviders } = await setup(bots)
    fake.setProvision((input) => ({
      botSecrets: { bot_key: `bot-key-${input.botId}-secret` },
      botConfig: { bank_id: 'shared-bank' }
    }))

    const res = await call('memoryProviders.initializeAuthorizedBots', { providerId: 'fake-mem' })
    const body = expectResult<{
      results: { botId: string; status: string; message?: string }[]
      summary: { total: number; provisioned: number; alreadyInitialized: number; failed: number }
    }>(res)
    expect(body.summary).toEqual({ total: 2, provisioned: 1, alreadyInitialized: 0, failed: 1 })
    expect(body.results.map((r) => r.status)).toEqual(['provisioned', 'failed'])
    expect(body.results[1].message).toContain('"bank_id" value already bound to another bot')
    expect(botsList[0].externalMemory?.botConfig).toEqual({ bank_id: 'shared-bank' })
    expect(botsList[1].externalMemory?.botConfig).toBeUndefined()
    expect(
      await memoryProviders.credentialStore.getBotSecretsInternal('bot-b', 'fake-mem')
    ).toEqual({})
  })

  it('serializes concurrent provisioning writes and rejects the second bot claiming a bound value', async () => {
    const bots: Bot[] = [
      makeBot({
        id: 'bot-a',
        name: 'Bot Alpha',
        folder: 'alpha',
        folderWorkspaceId: 'ws-alpha',
        externalMemory: { on: true, providerId: 'fake-mem' }
      }),
      makeBot({
        id: 'bot-b',
        name: 'Bot Beta',
        folder: 'beta',
        folderWorkspaceId: 'ws-beta',
        externalMemory: { on: true, providerId: 'fake-mem' }
      })
    ]
    const { call, botsList, memoryProviders, fake } = await setup(bots)
    fake.setProvision((input) => ({
      botSecrets: { bot_key: `bot-key-${input.botId}-secret` },
      botConfig: { bank_id: 'shared-concurrent-bank' }
    }))

    const [first, second] = await Promise.all([
      call('memoryProviders.initializeAuthorizedBots', {
        providerId: 'fake-mem',
        botIds: ['bot-a']
      }),
      call('memoryProviders.initializeAuthorizedBots', {
        providerId: 'fake-mem',
        botIds: ['bot-b']
      })
    ])
    const results = [
      ...expectResult<{ results: { botId: string; status: string }[] }>(first).results,
      ...expectResult<{ results: { botId: string; status: string }[] }>(second).results
    ]
    const provisioned = results.filter((r) => r.status === 'provisioned')
    const failed = results.filter((r) => r.status === 'failed')
    expect(provisioned).toHaveLength(1)
    expect(failed).toHaveLength(1)
    expect(botsList.find((b) => b.id === provisioned[0].botId)?.externalMemory?.botConfig).toEqual({
      bank_id: 'shared-concurrent-bank'
    })
    expect(
      botsList.find((b) => b.id === failed[0].botId)?.externalMemory?.botConfig
    ).toBeUndefined()
    expect(
      await memoryProviders.credentialStore.getBotSecretsInternal(failed[0].botId, 'fake-mem')
    ).toEqual({})
  })

  it('rolls back bot binding and redacts secrets when credential storage fails, then retries', async () => {
    const bots: Bot[] = [
      makeBot({
        id: 'bot-rollback',
        name: 'Rollback Bot',
        folder: 'rollback',
        folderWorkspaceId: 'ws-rollback'
      }),
      makeBot({
        id: 'bot-existing',
        name: 'Existing Bot',
        folder: 'existing',
        folderWorkspaceId: 'ws-existing',
        externalMemory: { on: true, providerId: 'fake-mem', botConfig: { shared: 'keep' } }
      })
    ]
    const { call, botsList, memoryProviders } = await setup(bots)
    const setSecrets = vi.spyOn(memoryProviders.credentialStore, 'setBotSecrets')
    try {
      setSecrets.mockRejectedValueOnce(
        new Error('vault write failed for bot-key-bot-rollback-secret')
      )
      const failedNew = await call('memoryProviders.initializeAuthorizedBots', {
        providerId: 'fake-mem',
        selectedBotIds: ['bot-rollback']
      })
      const failedNewText = JSON.stringify(failedNew)
      expect(failedNewText).not.toContain('bot-key-bot-rollback-secret')
      expect(failedNewText).toContain('[redacted]')
      expect(expectOk(failedNew).result).toMatchObject({
        results: [
          {
            botId: 'bot-rollback',
            status: 'failed',
            authorization: 'explicitly_selected'
          }
        ],
        summary: { total: 1, provisioned: 0, alreadyInitialized: 0, failed: 1 }
      })
      expect(botsList[0].externalMemory).toBeUndefined()
      expect(
        await memoryProviders.credentialStore.getBotSecretsInternal('bot-rollback', 'fake-mem')
      ).toEqual({})

      const retriedNew = await call('memoryProviders.initializeAuthorizedBots', {
        providerId: 'fake-mem',
        selectedBotIds: ['bot-rollback']
      })
      expect(expectOk(retriedNew).result).toMatchObject({
        summary: { total: 1, provisioned: 1, alreadyInitialized: 0, failed: 0 }
      })
      expect(botsList[0].externalMemory).toEqual({
        on: true,
        providerId: 'fake-mem',
        botConfig: { bank_id: 'bank-bot-rollback' }
      })
      expect(
        await memoryProviders.credentialStore.getBotSecretsInternal('bot-rollback', 'fake-mem')
      ).toEqual({ bot_key: 'bot-key-bot-rollback-secret' })

      setSecrets.mockRejectedValueOnce(
        new Error('vault write failed for bot-key-bot-existing-secret')
      )
      const failedExisting = await call('memoryProviders.initializeAuthorizedBots', {
        providerId: 'fake-mem',
        botIds: ['bot-existing']
      })
      expect(JSON.stringify(failedExisting)).not.toContain('bot-key-bot-existing-secret')
      expect(expectOk(failedExisting).result).toMatchObject({
        summary: { total: 1, provisioned: 0, alreadyInitialized: 0, failed: 1 }
      })
      expect(botsList[1].externalMemory).toEqual({
        on: true,
        providerId: 'fake-mem',
        botConfig: { shared: 'keep' }
      })
      expect(
        await memoryProviders.credentialStore.getBotSecretsInternal('bot-existing', 'fake-mem')
      ).toEqual({})

      const retriedExisting = await call('memoryProviders.initializeAuthorizedBots', {
        providerId: 'fake-mem',
        botIds: ['bot-existing']
      })
      expect(expectOk(retriedExisting).result).toMatchObject({
        summary: { total: 1, provisioned: 1, alreadyInitialized: 0, failed: 0 }
      })
      expect(botsList[1].externalMemory).toEqual({
        on: true,
        providerId: 'fake-mem',
        botConfig: { shared: 'keep', bank_id: 'bank-bot-existing' }
      })
    } finally {
      setSecrets.mockRestore()
    }
  })
})
