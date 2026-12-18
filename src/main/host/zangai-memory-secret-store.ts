import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import type {
  SecretSealing,
  SecretStore,
  SecretStoreFormat
} from '../../shared/secure-storage/secret-store'
import { isPackagedZangaiIdentity } from '../../shared/app-lifecycle/identity/zangai-app-identity'
import { argvRequestsServeMode } from '../startup/serve-launch/serve-mode-argv'
import {
  createDefaultZangaiMemoryKeychainClient,
  ZANGAI_MEMORY_KEYCHAIN_SERVICE,
  ZangaiMemoryKeychainError,
  zangaiMemoryAccountForProfile,
  type ZangaiMemoryKeychainClient
} from './zangai-memory-keychain'

const MASTER_KEY_BYTES = 32
const IV_BYTES = 12
const KDF_INFO_PREFIX = 'orca-zangai-memory/v1/'
const AAD_PREFIX = 'orca-zangai-memory/v1'
const ENVELOPE_VERSION = 1

type SealedEnvelope = {
  v: 1
  alg: 'aes-256-gcm'
  kdf: 'hkdf-sha256'
  purpose: string
  iv: string
  tag: string
  ciphertext: string
}

const keyCache = new Map<string, Buffer>()
const keyLoads = new Map<string, Promise<Buffer | null>>()

function cacheKey(service: string, account: string): string {
  return `${service}\u0000${account}`
}

function decodeMasterKey(raw: string): Buffer {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(raw)) {
    throw new ZangaiMemoryKeychainError(
      'ZANGAI_KEYCHAIN_INVALID_KEY',
      '[ZANGAI_KEYCHAIN_INVALID_KEY] 葬爱版记忆钥匙串条目格式无效，已拒绝使用且未覆盖该条目。请检查钥匙串条目或联系管理员。'
    )
  }
  const key = Buffer.from(raw, 'base64')
  if (key.length !== MASTER_KEY_BYTES) {
    throw new ZangaiMemoryKeychainError(
      'ZANGAI_KEYCHAIN_INVALID_KEY',
      '[ZANGAI_KEYCHAIN_INVALID_KEY] 葬爱版记忆钥匙串条目格式无效，已拒绝使用且未覆盖该条目。请检查钥匙串条目或联系管理员。'
    )
  }
  return key
}

export function isZangaiMemoryKeychainAllowed(): boolean {
  const isPackaged = Object.getOwnPropertyDescriptor(process, 'defaultApp')?.value !== true
  if (process.platform !== 'darwin' || !isPackaged || argvRequestsServeMode(process.argv)) {
    return false
  }
  return isPackagedZangaiIdentity()
}

export function resetZangaiMemoryKeychainCacheForTests(): void {
  keyCache.clear()
  keyLoads.clear()
}

export type ZangaiMemorySecretStoreOptions = {
  userDataPath: string
  purpose: string
  keychain?: ZangaiMemoryKeychainClient
  canUse?: () => boolean
}

export class ZangaiMemorySecretStore implements SecretStore {
  readonly service = ZANGAI_MEMORY_KEYCHAIN_SERVICE
  readonly account: string
  private readonly allowed: boolean
  private readonly keychain: ZangaiMemoryKeychainClient
  private readonly purpose: string
  private masterKey: Buffer | null = null

  constructor(options: ZangaiMemorySecretStoreOptions) {
    this.allowed = (options.canUse ?? isZangaiMemoryKeychainAllowed)()
    this.purpose = options.purpose
    this.account = zangaiMemoryAccountForProfile(options.userDataPath)
    this.keychain = options.keychain ?? createDefaultZangaiMemoryKeychainClient()
  }

  isEncryptionAvailable(_format?: SecretStoreFormat): boolean {
    return this.allowed && this.masterKey !== null
  }

  describeProtectionGap(): string | null {
    if (!this.allowed) {
      return '[ZANGAI_KEYCHAIN_UNAVAILABLE] 当前环境无法使用葬爱版独立记忆钥匙串。'
    }
    return this.masterKey ? null : '[ZANGAI_KEYCHAIN_KEY_MISSING] 葬爱版记忆钥匙串主密钥尚未准备。'
  }

  describeSealing(): SecretSealing {
    return this.masterKey && this.allowed
      ? { kind: 'os-keychain' }
      : { kind: 'none', reason: 'Zangai memory keychain key is not prepared' }
  }

  mockKeychain = (): boolean => false

  async prepareForRead(): Promise<void> {
    this.assertAllowed()
    if (this.masterKey) {
      return
    }
    const key = await this.loadExistingMasterKey()
    if (!key) {
      throw new ZangaiMemoryKeychainError(
        'ZANGAI_KEYCHAIN_KEY_MISSING',
        '[ZANGAI_KEYCHAIN_KEY_MISSING] 未找到葬爱版记忆钥匙串主密钥，但已有加密凭据。为避免覆盖旧凭据，已拒绝新建密钥。请恢复该葬爱版配置对应的钥匙串条目，或在确认丢弃旧凭据后清理对应凭据文件并重试。'
      )
    }
    this.masterKey = key
  }

  async prepareForWrite(options: { hasExistingCiphertext: boolean }): Promise<void> {
    this.assertAllowed()
    if (this.masterKey) {
      return
    }
    const existing = await this.loadOrCreateMasterKey(options.hasExistingCiphertext)
    this.masterKey = existing
  }

  encryptString(plainText: string): Buffer {
    return this.sealWithCurrentKey(plainText)
  }

  async encryptStringAsync(plainText: string, _format?: SecretStoreFormat): Promise<Buffer> {
    return this.sealWithCurrentKey(plainText)
  }

  decryptString(cipher: Buffer): string {
    return this.openWithCurrentKey(cipher)
  }

  async decryptStringAsync(cipher: Buffer, _format?: SecretStoreFormat): Promise<string> {
    return this.openWithCurrentKey(cipher)
  }

  private assertAllowed(): void {
    if (!this.allowed) {
      throw new ZangaiMemoryKeychainError(
        'ZANGAI_KEYCHAIN_UNAVAILABLE',
        '[ZANGAI_KEYCHAIN_UNAVAILABLE] 当前环境无法使用葬爱版独立记忆钥匙串。未写入凭据，也没有调用远端记忆服务。'
      )
    }
  }

  private requireKey(): Buffer {
    this.assertAllowed()
    if (!this.masterKey) {
      throw new ZangaiMemoryKeychainError(
        'ZANGAI_KEYCHAIN_KEY_MISSING',
        '[ZANGAI_KEYCHAIN_KEY_MISSING] 葬爱版记忆钥匙串主密钥尚未准备，已拒绝访问凭据。'
      )
    }
    return this.masterKey
  }

  private async loadExistingMasterKey(): Promise<Buffer | null> {
    const id = cacheKey(this.service, this.account)
    const cached = keyCache.get(id)
    if (cached) {
      return cached
    }
    const pending = keyLoads.get(id)
    if (pending) {
      return pending
    }
    const load = this.readKeychainKey(id)
    keyLoads.set(id, load)
    try {
      return await load
    } finally {
      keyLoads.delete(id)
    }
  }

  private async readKeychainKey(id: string): Promise<Buffer | null> {
    const raw = await this.keychain.readGenericPassword(this.service, this.account)
    if (raw === null) {
      return null
    }
    const key = decodeMasterKey(raw.trim())
    keyCache.set(id, key)
    return key
  }

  private async loadOrCreateMasterKey(hasExistingCiphertext: boolean): Promise<Buffer> {
    const id = cacheKey(this.service, this.account)
    const cached = keyCache.get(id)
    if (cached) {
      return cached
    }
    const pending = keyLoads.get(id)
    if (pending) {
      const existing = await pending
      if (existing) {
        return existing
      }
      return this.loadOrCreateMasterKey(hasExistingCiphertext)
    }
    const create = this.readOrCreateKeychainKey(id, hasExistingCiphertext)
    keyLoads.set(id, create)
    try {
      return await create
    } finally {
      keyLoads.delete(id)
    }
  }

  private async readOrCreateKeychainKey(
    id: string,
    hasExistingCiphertext: boolean
  ): Promise<Buffer> {
    const raw = await this.keychain.readGenericPassword(this.service, this.account)
    if (raw !== null) {
      const key = decodeMasterKey(raw.trim())
      keyCache.set(id, key)
      return key
    }
    if (hasExistingCiphertext) {
      throw new ZangaiMemoryKeychainError(
        'ZANGAI_KEYCHAIN_KEY_MISSING',
        '[ZANGAI_KEYCHAIN_KEY_MISSING] 未找到葬爱版记忆钥匙串主密钥，但已有加密凭据。为避免覆盖旧凭据，已拒绝新建密钥。请恢复该葬爱版配置对应的钥匙串条目，或在确认丢弃旧凭据后清理对应凭据文件并重试。'
      )
    }
    const generated = randomBytes(MASTER_KEY_BYTES).toString('base64')
    await this.keychain.createGenericPassword(this.service, this.account, generated)
    const key = decodeMasterKey(generated)
    keyCache.set(id, key)
    return key
  }

  private derivePurposeKey(masterKey: Buffer): Buffer {
    return Buffer.from(
      hkdfSync(
        'sha256',
        masterKey,
        Buffer.alloc(0),
        Buffer.from(`${KDF_INFO_PREFIX}${this.purpose}`, 'utf8'),
        MASTER_KEY_BYTES
      )
    )
  }

  private aad(): Buffer {
    return Buffer.from(`${AAD_PREFIX}|${this.service}|${this.account}|${this.purpose}`, 'utf8')
  }

  private sealWithCurrentKey(plainText: string): Buffer {
    const key = this.derivePurposeKey(this.requireKey())
    const iv = randomBytes(IV_BYTES)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(this.aad())
    const ciphertext = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
    const envelope: SealedEnvelope = {
      v: ENVELOPE_VERSION,
      alg: 'aes-256-gcm',
      kdf: 'hkdf-sha256',
      purpose: this.purpose,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64')
    }
    return Buffer.from(JSON.stringify(envelope), 'utf8')
  }

  private openWithCurrentKey(cipherBuffer: Buffer): string {
    const key = this.derivePurposeKey(this.requireKey())
    let envelope: SealedEnvelope
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: envelope fields are validated immediately below before use
      envelope = JSON.parse(cipherBuffer.toString('utf8')) as SealedEnvelope
    } catch {
      throw this.decryptError()
    }
    if (
      !envelope ||
      envelope.v !== ENVELOPE_VERSION ||
      envelope.alg !== 'aes-256-gcm' ||
      envelope.kdf !== 'hkdf-sha256' ||
      envelope.purpose !== this.purpose ||
      typeof envelope.iv !== 'string' ||
      typeof envelope.tag !== 'string' ||
      typeof envelope.ciphertext !== 'string'
    ) {
      throw this.decryptError()
    }
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'))
      decipher.setAAD(this.aad())
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
      return Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
        decipher.final()
      ]).toString('utf8')
    } catch {
      throw this.decryptError()
    }
  }

  private decryptError(): ZangaiMemoryKeychainError {
    return new ZangaiMemoryKeychainError(
      'ZANGAI_KEYCHAIN_DECRYPT_FAILED',
      '[ZANGAI_KEYCHAIN_DECRYPT_FAILED] 无法解密已有葬爱版记忆凭据（主密钥不匹配或数据损坏）。为避免覆盖旧凭据，已拒绝写入。请恢复正确钥匙串条目或清理对应凭据文件后重试。'
    )
  }
}

export function createZangaiMemorySecretStore(
  options: ZangaiMemorySecretStoreOptions
): SecretStore | null {
  const allowed = (options.canUse ?? isZangaiMemoryKeychainAllowed)()
  if (!allowed || !options.userDataPath || !options.purpose) {
    return null
  }
  return new ZangaiMemorySecretStore({ ...options, canUse: () => true })
}
