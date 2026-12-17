import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { expect } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import { applyBotUpdates, type BotHostUpdates } from '../../../../shared/rpc-contract/bots-params'
import { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { DESKTOP_RPC_CALLER } from '../callers/rpc-caller-identity'
import { RpcDispatcher } from '../dispatcher'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcResponse, RpcSuccess } from '../core'
import { MEMORY_PROVIDER_METHODS } from './memory-providers'
import { BOT_MEMORY_METHODS } from './bots-memory'

export const ADMIN_SECRET = 'rk_root_secret_value_123'

export function expectOk(res: RpcResponse): RpcSuccess {
  expect(res.ok).toBe(true)
  if (!res.ok) {
    throw new Error('Expected RPC success')
  }
  return res
}

export function expectResult<T>(res: RpcResponse): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each test asserts the RPC result shape through this explicit generic
  return expectOk(res).result as T
}

export function expectFail(res: RpcResponse): string {
  expect(res.ok).toBe(false)
  if (res.ok) {
    throw new Error('Expected RPC failure')
  }
  return JSON.stringify(res)
}

export function installFakeEncryptedSecretStore(): () => void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plain) =>
      Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher) =>
      Buffer.from(cipher.toString('utf8').slice(4), 'base64').toString('utf8')
  })
  return () => {
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => 'unavailable',
      encryptString: () => {
        throw new Error('unavailable')
      },
      decryptString: () => {
        throw new Error('unavailable')
      }
    })
  }
}

export function makeBot(
  overrides: Partial<Bot> & { id: string; name: string; folder: string; folderWorkspaceId: string }
): Bot {
  return {
    hostId: 'local',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides
  }
}

export function makeHarness(userDataPath: string, botsList: Bot[], botsRoot?: string) {
  const snapshotBots = (): Bot[] => {
    const snapshot = [...botsList]
    Object.freeze(snapshot)
    return snapshot
  }
  let updateQueue = Promise.resolve()
  const counters = { forget: 0, change: 0, undo: 0 }
  const memoryProviders = new MemoryProviderService({
    userDataPath,
    bots: snapshotBots,
    ...(botsRoot ? { botsRoot: () => botsRoot } : {})
  })
  const runtime = {
    getRuntimeId: () => 'test-runtime',
    memoryProviders,
    bots: {
      enabled: () => true,
      assertEnabled: () => {},
      list: snapshotBots,
      memory: {
        forget: async () => {
          counters.forget += 1
          return true
        },
        change: async () => {
          counters.change += 1
          return null
        },
        undo: async () => {
          counters.undo += 1
          return null
        },
        history: async () => []
      },
      update: (
        botId: string,
        updater: BotHostUpdates | ((current: Bot) => BotHostUpdates | null)
      ) => {
        const run = updateQueue.then(() => {
          const idx = botsList.findIndex((b) => b.id === botId)
          if (idx === -1) {
            throw new Error(`Bot ${botId} not found`)
          }
          const current = botsList[idx]
          const updates = typeof updater === 'function' ? updater(current) : updater
          if (updates === null) {
            return current
          }
          const next = applyBotUpdates(current, updates)
          botsList[idx] = next
          return next
        })
        updateQueue = run.then(
          () => undefined,
          () => undefined
        )
        return run
      }
    },
    lookAround: { botOfLook: () => null }
  }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: harness mirrors the runtime subset used by MEMORY_PROVIDER_METHODS.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: [...MEMORY_PROVIDER_METHODS, ...BOT_MEMORY_METHODS]
  })
  const call = async (method: string, params: unknown, caller = DESKTOP_RPC_CALLER) =>
    dispatcher.dispatch({ id: `${method}-1`, authToken: 'test', method, params }, { caller })
  return { memoryProviders, botsList, call, counters }
}

export { makeFakeProvider } from './memory-providers-test-fake-provider'

export async function seedAdminConfig(call: ReturnType<typeof makeHarness>['call']): Promise<void> {
  const res = await call('memoryProviders.updateAdminConfig', {
    providerId: 'fake-mem',
    adminConfig: { endpoint: 'https://fake-memory.example.test', root_key: ADMIN_SECRET }
  })
  expect(res.ok).toBe(true)
}

export async function seedBotBinding(
  memoryProviders: MemoryProviderService,
  botsList: Bot[],
  botId: string,
  providerId = 'fake-mem'
): Promise<void> {
  const idx = botsList.findIndex((bot) => bot.id === botId)
  botsList[idx] = {
    ...botsList[idx],
    externalMemory: {
      on: true,
      providerId,
      botConfig: { bank_id: `bank-${botId}` }
    }
  }
  await memoryProviders.credentialStore.setBotSecrets(botId, providerId, {
    bot_key: `bot-key-${botId}-secret`
  })
}

export async function makeBotHome(
  botsRoot: string,
  bot: Bot,
  marker: string,
  topic = 'Native Memory'
): Promise<{ memoryPath: string; topicPath: string }> {
  const folder = join(botsRoot, bot.folder)
  await mkdir(join(folder, 'memory'), { recursive: true })
  const memoryPath = join(folder, 'MEMORY.md')
  const topicPath = join(folder, 'memory', 'topic.md')
  await writeFile(join(folder, 'SOUL.md'), `Soul of ${bot.name}\n`)
  await writeFile(memoryPath, `# ${topic}\n- ${marker}\n- shared routine\n`)
  await writeFile(topicPath, `# ${topic}\n- ${marker}\n`)
  return { memoryPath, topicPath }
}

export async function snapshotFiles(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.isFile()) {
        out[relative(root, full)] = createHash('sha256')
          .update(await readFile(full))
          .digest('hex')
      }
    }
  }
  await walk(root)
  return out
}
