import { afterEach, describe, expect, it } from 'vitest'
import { setPackagedZangaiIdentity } from '../../shared/app-lifecycle/identity/zangai-app-identity'
import {
  CliZangaiMemoryKeychainClient,
  zangaiMemoryAccountForProfile,
  ZANGAI_MEMORY_KEYCHAIN_SERVICE,
  type ZangaiMemoryKeychainClient,
  type ZangaiSecurityRunner
} from './zangai-memory-keychain'
import {
  createZangaiMemorySecretStore,
  isZangaiMemoryKeychainAllowed,
  resetZangaiMemoryKeychainCacheForTests,
  ZangaiMemorySecretStore
} from './zangai-memory-secret-store'

const VALID_KEY = 'A'.repeat(43).padEnd(44, '=')
const OTHER_KEY = 'B'.repeat(43).padEnd(44, '=')

type SecurityResult = {
  code?: number | null
  stdout?: string
  stderr?: string
  timedOut?: boolean
}

function makeSecurityClient(results: SecurityResult[]) {
  const calls: Parameters<ZangaiSecurityRunner>[0][] = []
  const run: ZangaiSecurityRunner = async (spec) => {
    calls.push(spec)
    const next = results.shift()
    if (!next) {
      throw new Error(`unexpected security call: ${spec.args.join(' ')}`)
    }
    return {
      code: next.code ?? 0,
      stdout: next.stdout ?? '',
      stderr: next.stderr ?? '',
      timedOut: next.timedOut ?? false
    }
  }
  return { calls, client: new CliZangaiMemoryKeychainClient(run, 1234) }
}

type FakeKeychain = {
  client: ZangaiMemoryKeychainClient
  entries: Map<string, string>
  calls: { reads: number; writes: number }
}

function makeFakeKeychain(): FakeKeychain {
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

type StubbedProcessKey = 'platform' | 'execPath' | 'argv' | 'defaultApp'

const STUBBED_PROCESS_KEYS: StubbedProcessKey[] = ['platform', 'execPath', 'argv', 'defaultApp']
const savedDescriptors = {
  platform: Object.getOwnPropertyDescriptor(process, 'platform'),
  execPath: Object.getOwnPropertyDescriptor(process, 'execPath'),
  argv: Object.getOwnPropertyDescriptor(process, 'argv'),
  defaultApp: Object.getOwnPropertyDescriptor(process, 'defaultApp')
}

function setProcessProperty(key: StubbedProcessKey, value: unknown): void {
  Object.defineProperty(process, key, {
    value,
    configurable: true,
    writable: true,
    enumerable: true
  })
}

function restoreProcess(): void {
  for (const key of STUBBED_PROCESS_KEYS) {
    const descriptor = savedDescriptors[key]
    if (descriptor) {
      Object.defineProperty(process, key, descriptor)
    } else {
      Reflect.deleteProperty(process, key)
    }
  }
}

afterEach(async () => {
  restoreProcess()
  setPackagedZangaiIdentity(false)
  resetZangaiMemoryKeychainCacheForTests()
})

describe('CliZangaiMemoryKeychainClient', () => {
  it('reads with the exact security args and maps failures without leaking output', async () => {
    const absent = makeSecurityClient([{ code: 44 }])
    await expect(absent.client.readGenericPassword('svc.test', 'acct-1')).resolves.toBeNull()
    expect(absent.calls).toEqual([
      {
        args: ['find-generic-password', '-s', 'svc.test', '-a', 'acct-1', '-w'],
        timeoutMs: 1234
      }
    ])

    const found = makeSecurityClient([{ code: 0, stdout: `${VALID_KEY}\n` }])
    await expect(found.client.readGenericPassword('svc.test', 'acct-1')).resolves.toBe(VALID_KEY)

    for (const code of [51, 128]) {
      const denied = makeSecurityClient([
        { code, stdout: 'secret-stdout', stderr: 'secret-stderr' }
      ])
      const error = await denied.client
        .readGenericPassword('svc', 'acct')
        .catch((err: unknown) => err)
      expect(error).toMatchObject({ code: 'ZANGAI_KEYCHAIN_ACCESS_DENIED' })
      expect(error instanceof Error ? error.message : '').not.toContain('secret-')
    }

    for (const result of [{ timedOut: true, code: null }, { code: 36 }]) {
      const unanswered = makeSecurityClient([result])
      await expect(unanswered.client.readGenericPassword('svc', 'acct')).rejects.toMatchObject({
        code: 'ZANGAI_KEYCHAIN_UNANSWERED'
      })
    }

    const failed = makeSecurityClient([
      { code: 1, stdout: 'secret-stdout', stderr: 'secret-stderr' }
    ])
    await expect(failed.client.readGenericPassword('svc', 'acct')).rejects.toMatchObject({
      code: 'ZANGAI_KEYCHAIN_COMMAND_FAILED',
      message: expect.not.stringContaining('secret-')
    })

    const empty = makeSecurityClient([{ code: 0, stdout: '\n' }])
    await expect(empty.client.readGenericPassword('svc', 'acct')).rejects.toMatchObject({
      code: 'ZANGAI_KEYCHAIN_INVALID_KEY'
    })
  })

  it('adds via security -i stdin, verifies readback, and treats a same-value duplicate as idempotent', async () => {
    const created = makeSecurityClient([{ code: 0 }, { code: 0, stdout: `${VALID_KEY}\n` }])
    await created.client.createGenericPassword('svc.test', 'acct-1', VALID_KEY)
    expect(created.calls).toEqual([
      {
        args: ['-i'],
        input: `add-generic-password -s "svc.test" -a "acct-1" -w ${VALID_KEY}\n`,
        timeoutMs: 1234
      },
      {
        args: ['find-generic-password', '-s', 'svc.test', '-a', 'acct-1', '-w'],
        timeoutMs: 1234
      }
    ])

    const duplicateSame = makeSecurityClient([{ code: 45 }, { code: 0, stdout: `${VALID_KEY}\n` }])
    await expect(
      duplicateSame.client.createGenericPassword('svc', 'acct', VALID_KEY)
    ).resolves.toBeUndefined()
    expect(duplicateSame.calls).toHaveLength(2)

    const duplicateOther = makeSecurityClient([{ code: 45 }, { code: 0, stdout: OTHER_KEY }])
    await expect(
      duplicateOther.client.createGenericPassword('svc', 'acct', VALID_KEY)
    ).rejects.toMatchObject({ code: 'ZANGAI_KEYCHAIN_COMMAND_FAILED' })

    const mismatched = makeSecurityClient([{ code: 0 }, { code: 0, stdout: OTHER_KEY }])
    await expect(
      mismatched.client.createGenericPassword('svc', 'acct', VALID_KEY)
    ).rejects.toMatchObject({ code: 'ZANGAI_KEYCHAIN_COMMAND_FAILED' })
  })

  it('rejects unsafe targets and non-base64 key material before running security', async () => {
    for (const [service, account] of [
      ['bad"service', 'acct'],
      ['svc', 'acct\n'],
      ['', 'acct']
    ]) {
      const unsafe = makeSecurityClient([])
      await expect(unsafe.client.readGenericPassword(service, account)).rejects.toMatchObject({
        code: 'ZANGAI_KEYCHAIN_INVALID_KEY'
      })
      await expect(
        unsafe.client.createGenericPassword(service, account, VALID_KEY)
      ).rejects.toMatchObject({ code: 'ZANGAI_KEYCHAIN_INVALID_KEY' })
      expect(unsafe.calls).toHaveLength(0)
    }

    for (const value of ['has space', 'quote"value', 'line\nbreak']) {
      const unsafeValue = makeSecurityClient([])
      await expect(
        unsafeValue.client.createGenericPassword('svc', 'acct', value)
      ).rejects.toMatchObject({ code: 'ZANGAI_KEYCHAIN_INVALID_KEY' })
      expect(unsafeValue.calls).toHaveLength(0)
    }
  })
})

describe('ZangaiMemorySecretStore', () => {
  it('seals per purpose and recovers across a cache reset without rewriting the keychain key', async () => {
    resetZangaiMemoryKeychainCacheForTests()
    const fake = makeFakeKeychain()
    const userDataPath = `/tmp/orca-zangai-test-${process.pid}`
    const account = zangaiMemoryAccountForProfile(userDataPath)
    const first = new ZangaiMemorySecretStore({
      userDataPath,
      purpose: 'memory-credentials',
      keychain: fake.client,
      canUse: () => true
    })
    expect(first.service).toBe(ZANGAI_MEMORY_KEYCHAIN_SERVICE)
    expect(first.account).toBe(account)
    expect(first.isEncryptionAvailable()).toBe(false)

    await first.prepareForWrite({ hasExistingCiphertext: false })
    expect(first.isEncryptionAvailable()).toBe(true)
    expect(first.describeSealing().kind).toBe('os-keychain')
    const sealed = await first.encryptStringAsync('rk_live_secret', 'electron-sync')
    const envelopeText = sealed.toString('utf8')
    expect(envelopeText).not.toContain('rk_live_secret')
    expect(JSON.parse(envelopeText)).toMatchObject({
      v: 1,
      alg: 'aes-256-gcm',
      kdf: 'hkdf-sha256',
      purpose: 'memory-credentials'
    })
    expect(fake.calls.writes).toBe(1)
    expect(fake.entries.get(`${ZANGAI_MEMORY_KEYCHAIN_SERVICE}\0${account}`)).toMatch(
      /^[A-Za-z0-9+/]{43}=$/
    )

    resetZangaiMemoryKeychainCacheForTests()
    const restarted = new ZangaiMemorySecretStore({
      userDataPath,
      purpose: 'memory-credentials',
      keychain: fake.client,
      canUse: () => true
    })
    await restarted.prepareForRead()
    await expect(restarted.decryptStringAsync(sealed, 'electron-sync')).resolves.toBe(
      'rk_live_secret'
    )
    expect(fake.calls.writes).toBe(1)

    resetZangaiMemoryKeychainCacheForTests()
    const otherPurpose = new ZangaiMemorySecretStore({
      userDataPath,
      purpose: 'plugin-secrets:other',
      keychain: fake.client,
      canUse: () => true
    })
    await otherPurpose.prepareForRead()
    await expect(otherPurpose.decryptStringAsync(sealed)).rejects.toMatchObject({
      code: 'ZANGAI_KEYCHAIN_DECRYPT_FAILED'
    })
  })

  it('refuses to create or overwrite when ciphertext exists but the keychain key is missing', async () => {
    resetZangaiMemoryKeychainCacheForTests()
    const fake = makeFakeKeychain()
    const store = new ZangaiMemorySecretStore({
      userDataPath: `/tmp/orca-zangai-missing-${process.pid}`,
      purpose: 'memory-credentials',
      keychain: fake.client,
      canUse: () => true
    })
    await expect(store.prepareForRead()).rejects.toMatchObject({
      code: 'ZANGAI_KEYCHAIN_KEY_MISSING'
    })
    await expect(store.prepareForWrite({ hasExistingCiphertext: true })).rejects.toMatchObject({
      code: 'ZANGAI_KEYCHAIN_KEY_MISSING'
    })
    expect(fake.calls.writes).toBe(0)

    resetZangaiMemoryKeychainCacheForTests()
    const fresh = new ZangaiMemorySecretStore({
      userDataPath: `/tmp/orca-zangai-fresh-${process.pid}`,
      purpose: 'memory-credentials',
      keychain: fake.client,
      canUse: () => true
    })
    await expect(fresh.prepareForWrite({ hasExistingCiphertext: false })).resolves.toBeUndefined()
    expect(fake.calls.writes).toBe(1)
  })

  it('gates creation on canUse and required options and fails closed when unavailable', async () => {
    const fake = makeFakeKeychain()
    expect(
      createZangaiMemorySecretStore({
        userDataPath: '/tmp/profile',
        purpose: 'memory-credentials',
        canUse: () => false
      })
    ).toBeNull()
    expect(
      createZangaiMemorySecretStore({ userDataPath: '', purpose: 'p', canUse: () => true })
    ).toBeNull()
    expect(
      createZangaiMemorySecretStore({ userDataPath: '/tmp/p', purpose: '', canUse: () => true })
    ).toBeNull()

    const blocked = new ZangaiMemorySecretStore({
      userDataPath: '/tmp/profile',
      purpose: 'memory-credentials',
      keychain: fake.client,
      canUse: () => false
    })
    expect(blocked.isEncryptionAvailable()).toBe(false)
    expect(blocked.describeProtectionGap()).toContain('ZANGAI_KEYCHAIN_UNAVAILABLE')
    await expect(blocked.prepareForWrite({ hasExistingCiphertext: false })).rejects.toMatchObject({
      code: 'ZANGAI_KEYCHAIN_UNAVAILABLE'
    })
    expect(() => blocked.encryptString('secret')).toThrow(/ZANGAI_KEYCHAIN_UNAVAILABLE/)
    expect(fake.calls).toEqual({ reads: 0, writes: 0 })
  })

  it('isZangaiMemoryKeychainAllowed requires resolved Zangai package identity with no defaultApp or serve mode', () => {
    const zangaiExec = '/Applications/orca葬爱版.app/Contents/MacOS/orca葬爱版'
    setProcessProperty('platform', 'darwin')
    setProcessProperty('execPath', zangaiExec)
    setProcessProperty('argv', [zangaiExec])
    setProcessProperty('defaultApp', false)
    setPackagedZangaiIdentity(true)
    expect(isZangaiMemoryKeychainAllowed()).toBe(true)

    setProcessProperty('argv', [zangaiExec, '--serve'])
    expect(isZangaiMemoryKeychainAllowed()).toBe(false)
    setProcessProperty('argv', [zangaiExec, 'serve'])
    expect(isZangaiMemoryKeychainAllowed()).toBe(false)
    setProcessProperty('argv', [zangaiExec, '--user-data-dir', 'serve'])
    expect(isZangaiMemoryKeychainAllowed()).toBe(true)

    setProcessProperty('defaultApp', true)
    expect(isZangaiMemoryKeychainAllowed()).toBe(false)
    setProcessProperty('defaultApp', false)
    setProcessProperty('platform', 'linux')
    expect(isZangaiMemoryKeychainAllowed()).toBe(false)
    setProcessProperty('platform', 'darwin')
    setPackagedZangaiIdentity(false)
    expect(isZangaiMemoryKeychainAllowed()).toBe(false)
  })
})
