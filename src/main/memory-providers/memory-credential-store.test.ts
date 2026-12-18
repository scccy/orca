import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { setSecretStore, type SecretStore } from '../../shared/secure-storage/secret-store'
import type { ZangaiMemoryKeychainClient } from '../host/zangai-memory-keychain'
import {
  resetZangaiMemoryKeychainCacheForTests,
  ZangaiMemorySecretStore
} from '../host/zangai-memory-secret-store'
import {
  defaultMemoryAdminSecretsPath,
  defaultMemoryBotSecretsPath,
  MemoryCredentialStore
} from './memory-credential-store'

function installFakeEncryptedSecretStore(available = true): () => void {
  const store: SecretStore = {
    isEncryptionAvailable: () => available,
    describeProtectionGap: () => (available ? null : 'unavailable'),
    encryptString: (plain) =>
      Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher) => {
      const encoded = cipher.toString('utf8')
      if (!encoded.startsWith('enc:')) {
        throw new Error('corrupt ciphertext')
      }
      return Buffer.from(encoded.slice(4), 'base64').toString('utf8')
    }
  }
  setSecretStore(store)
  return () => {
    // Re-install default unavailable stub after test if needed.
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

describe('MemoryCredentialStore', () => {
  const tempDirs: string[] = []
  let resetStore: (() => void) | null = null

  afterEach(async () => {
    resetStore?.()
    resetStore = null
    resetZangaiMemoryKeychainCacheForTests()
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('encrypts admin root_key and per-bot bot_key on disk without plaintext leakage', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-creds-'))
    tempDirs.push(dir)
    resetStore = installFakeEncryptedSecretStore(true)

    const store = new MemoryCredentialStore(dir)
    await store.setAdminSecrets('provider-a', { root_key: 'rk_live_super_secret_123' })
    await store.setBotSecrets('bot-1', 'provider-a', { bot_key: 'bk_bot_secret_456' })

    const adminRaw = await readFile(defaultMemoryAdminSecretsPath(dir), 'utf8')
    const botRaw = await readFile(defaultMemoryBotSecretsPath(dir), 'utf8')
    expect(adminRaw).not.toContain('rk_live_super_secret_123')
    expect(botRaw).not.toContain('bk_bot_secret_456')

    expect(await store.getAdminSecretConfigured('provider-a', ['root_key', 'other'])).toEqual({
      root_key: true,
      other: false
    })
    expect(await store.getBotSecretConfigured('bot-1', 'provider-a', ['bot_key'])).toEqual({
      bot_key: true
    })
    expect(await store.getAdminSecretsInternal('provider-a')).toEqual({
      root_key: 'rk_live_super_secret_123'
    })
    expect(await store.getBotSecretsInternal('bot-1', 'provider-a')).toEqual({
      bot_key: 'bk_bot_secret_456'
    })

    await store.deleteBotSecrets('bot-1')
    expect(await store.getBotSecretsInternal('bot-1', 'provider-a')).toEqual({})
  })

  it('refuses to persist secrets when encrypted OS storage is unavailable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-creds-unavail-'))
    tempDirs.push(dir)
    resetStore = installFakeEncryptedSecretStore(false)

    const store = new MemoryCredentialStore(dir)
    await expect(store.setAdminSecrets('provider-a', { root_key: 'secret' })).rejects.toThrow(
      /unavailable|refusing/i
    )
    await expect(store.setBotSecrets('bot-1', 'provider-a', { bot_key: 'secret' })).rejects.toThrow(
      /unavailable|refusing/i
    )
  })

  it('recovers bot keys across keychain restart and refuses to overwrite when the key is missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-creds-zangai-'))
    tempDirs.push(dir)
    const paths = {
      adminPath: defaultMemoryAdminSecretsPath(dir),
      botPath: defaultMemoryBotSecretsPath(dir)
    }
    const makeKeychain = (): {
      client: ZangaiMemoryKeychainClient
      entries: Map<string, string>
      calls: { reads: number; writes: number }
    } => {
      const entries = new Map<string, string>()
      const calls = { reads: 0, writes: 0 }
      return {
        entries,
        calls,
        client: {
          async readGenericPassword(service, account) {
            calls.reads += 1
            return entries.get(`${service}\0${account}`) ?? null
          },
          async createGenericPassword(service, account, value) {
            calls.writes += 1
            entries.set(`${service}\0${account}`, value)
          }
        }
      }
    }
    const makeStore = (keychain: ZangaiMemoryKeychainClient) =>
      new MemoryCredentialStore(paths, {
        secretStore: new ZangaiMemorySecretStore({
          userDataPath: dir,
          purpose: 'memory-credentials',
          keychain,
          canUse: () => true
        })
      })

    resetZangaiMemoryKeychainCacheForTests()
    const fake = makeKeychain()
    const first = makeStore(fake.client)
    await first.preflightWrite()
    await first.setBotSecrets('bot-1', 'provider-a', { bot_key: 'bk_bot_secret_456' })
    const raw = await readFile(paths.botPath, 'utf8')
    expect(raw).not.toContain('bk_bot_secret_456')
    expect(fake.calls.writes).toBe(1)

    resetZangaiMemoryKeychainCacheForTests()
    const restarted = makeStore(fake.client)
    await restarted.preflightWrite()
    await expect(restarted.getBotSecretsInternal('bot-1', 'provider-a')).resolves.toEqual({
      bot_key: 'bk_bot_secret_456'
    })
    expect(fake.calls.writes).toBe(1)

    resetZangaiMemoryKeychainCacheForTests()
    const empty = makeKeychain()
    const missingKey = makeStore(empty.client)
    await expect(missingKey.preflightWrite()).rejects.toThrow(/ZANGAI_KEYCHAIN_KEY_MISSING/)
    await expect(
      missingKey.setBotSecrets('bot-1', 'provider-a', { bot_key: 'bk_replacement' })
    ).rejects.toThrow(/ZANGAI_KEYCHAIN_KEY_MISSING/)
    expect(empty.calls.writes).toBe(0)
    await expect(readFile(paths.botPath, 'utf8')).resolves.toBe(raw)
  })
})
