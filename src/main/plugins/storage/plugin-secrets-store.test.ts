import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const storageMocks = vi.hoisted(() => ({
  available: true,
  backend: 'gnome_libsecret',
  encryptString: vi.fn((value: string) => Buffer.from(`encrypted:${value}`, 'utf8')),
  decryptString: vi.fn((value: Buffer) => {
    const text = value.toString('utf8')
    if (!text.startsWith('encrypted:')) {
      throw new Error('wrong key or corrupt ciphertext')
    }
    return text.slice('encrypted:'.length)
  })
}))

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => storageMocks.available,
    encryptString: storageMocks.encryptString,
    decryptString: storageMocks.decryptString,
    getSelectedStorageBackend: () => storageMocks.backend
  }
}))

import { PluginSecretsStore } from './plugin-secrets-store'
import type { ZangaiMemoryKeychainClient } from '../../host/zangai-memory-keychain'
import {
  resetZangaiMemoryKeychainCacheForTests,
  ZangaiMemorySecretStore
} from '../../host/zangai-memory-secret-store'
import {
  bindPluginHostServices,
  type PluginRuntimeDelegate
} from '../workers/host-api/plugin-host-service-bindings'

const roots: string[] = []
const originalPlatform = process.platform

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-secrets-'))
  roots.push(root)
  return root
}

beforeEach(() => {
  storageMocks.available = true
  storageMocks.backend = 'gnome_libsecret'
  storageMocks.encryptString.mockImplementation((value) =>
    Buffer.from(`encrypted:${value}`, 'utf8')
  )
  storageMocks.decryptString.mockImplementation((value) => {
    const text = value.toString('utf8')
    if (!text.startsWith('encrypted:')) {
      throw new Error('wrong key or corrupt ciphertext')
    }
    return text.slice('encrypted:'.length)
  })
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  resetZangaiMemoryKeychainCacheForTests()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function makeFakeKeychain(): {
  client: ZangaiMemoryKeychainClient
  calls: { reads: number; writes: number }
} {
  const entries = new Map<string, string>()
  const calls = { reads: 0, writes: 0 }
  return {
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

describe('PluginSecretsStore', () => {
  it('fails closed without OS encryption and writes no plaintext file', async () => {
    const root = await tempRoot()
    storageMocks.available = false
    const store = new PluginSecretsStore(root, 'acme.demo')

    await expect(store.set('token', 'plaintext')).resolves.toMatchObject({ ok: false })
    await expect(store.get('token')).resolves.toMatchObject({ ok: true, value: null })
    await expect(readFile(join(root, 'acme.demo', 'secrets.json.enc'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('recovers Zangai memory plugin secrets across restart and refuses to overwrite without the key', async () => {
    const root = await tempRoot()
    const userDataPath = join(root, 'profile')
    const fake = makeFakeKeychain()
    const makeStore = (keychain: ZangaiMemoryKeychainClient) =>
      new PluginSecretsStore(root, 'acme.hindsight', {
        secretStore: new ZangaiMemorySecretStore({
          userDataPath,
          purpose: 'plugin-secrets:acme.hindsight',
          keychain,
          canUse: () => true
        }),
        format: 'zangai-memory-keychain-v1'
      })

    resetZangaiMemoryKeychainCacheForTests()
    const first = makeStore(fake.client)
    await expect(first.set('signingKey', 'plugin_signature_secret_123')).resolves.toEqual({
      ok: true,
      value: true
    })
    const vaultPath = join(root, 'acme.hindsight', 'secrets.json.enc')
    const raw = await readFile(vaultPath, 'utf8')
    expect(raw).toContain('"format": "zangai-memory-keychain-v1"')
    expect(raw).not.toContain('plugin_signature_secret_123')
    expect(fake.calls.writes).toBe(1)

    resetZangaiMemoryKeychainCacheForTests()
    const restarted = makeStore(fake.client)
    await expect(restarted.get('signingKey')).resolves.toEqual({
      ok: true,
      value: 'plugin_signature_secret_123'
    })
    expect(fake.calls.writes).toBe(1)

    resetZangaiMemoryKeychainCacheForTests()
    const empty = makeFakeKeychain()
    const missingKey = makeStore(empty.client)
    await expect(missingKey.set('signingKey', 'replacement')).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('ZANGAI_KEYCHAIN_KEY_MISSING')
    })
    await expect(missingKey.preflightWrite()).rejects.toThrow(/ZANGAI_KEYCHAIN_KEY_MISSING/)
    expect(empty.calls.writes).toBe(0)
    await expect(readFile(vaultPath, 'utf8')).resolves.toBe(raw)
  })

  it('refuses to overwrite a custom vault written in another format', async () => {
    const root = await tempRoot()
    const vaultDir = join(root, 'acme.hindsight')
    await mkdir(vaultDir, { recursive: true })
    const vaultPath = join(vaultDir, 'secrets.json.enc')
    const original = '{"version":1,"format":"electron-safe-storage-v1","ciphertexts":{"k":"x"}}'
    await writeFile(vaultPath, original)
    const store = new PluginSecretsStore(root, 'acme.hindsight', {
      secretStore: new ZangaiMemorySecretStore({
        userDataPath: join(root, 'profile'),
        purpose: 'plugin-secrets:acme.hindsight',
        keychain: makeFakeKeychain().client,
        canUse: () => true
      }),
      format: 'zangai-memory-keychain-v1'
    })

    await expect(store.set('k', 'replacement')).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('ZANGAI_KEYCHAIN_VAULT_UNREADABLE')
    })
    await expect(readFile(vaultPath, 'utf8')).resolves.toBe(original)
  })

  it('keeps the Zangai keychain isolated to the memory provider plugin when safeStorage is withheld', async () => {
    const root = await tempRoot()
    const userDataPath = join(root, 'profile')
    const pluginsDataDir = join(userDataPath, 'plugins-data')
    const fake = makeFakeKeychain()
    const delegate: PluginRuntimeDelegate = {
      async resolveActiveWorktreeContext() {
        return null
      },
      async listTerminals() {
        return { terminals: [] }
      },
      async sendTerminal() {
        return { accepted: false }
      },
      async dispatchPluginNotification() {
        return { delivered: false }
      }
    }
    storageMocks.available = false
    const memoryServices = bindPluginHostServices({
      delegate,
      pluginsDataDir,
      pluginKey: 'acme.hindsight',
      userDataPath,
      memoryProviderPlugin: true,
      memorySecretStoreFactory: (key) =>
        new ZangaiMemorySecretStore({
          userDataPath,
          purpose: `plugin-secrets:${key}`,
          keychain: fake.client,
          canUse: () => true
        })
    })

    await expect(
      memoryServices.secrets.set('acme.hindsight', 'signingKey', 'hindsight_secret_123')
    ).resolves.toEqual({ ok: true, value: true })
    await expect(memoryServices.secrets.get('acme.hindsight', 'signingKey')).resolves.toEqual({
      ok: true,
      value: 'hindsight_secret_123'
    })
    expect(memoryServices.secrets.protection('acme.hindsight')).toBe('os-keyring')
    expect(memoryServices.secrets.protection('acme.other')).toBe('unavailable')
    await expect(
      memoryServices.secrets.set('acme.other', 'token', 'plaintext')
    ).resolves.toMatchObject({ ok: false })

    const otherServices = bindPluginHostServices({
      delegate,
      pluginsDataDir,
      pluginKey: 'acme.other',
      userDataPath,
      memoryProviderPlugin: false,
      memorySecretStoreFactory: () => {
        throw new Error('non-memory plugin must not receive the Zangai store')
      }
    })
    expect(otherServices.secrets.protection('acme.other')).toBe('unavailable')
    await expect(
      otherServices.secrets.set('acme.other', 'token', 'plaintext')
    ).resolves.toMatchObject({ ok: false })
    expect(fake.calls.writes).toBe(1)
  })
})
