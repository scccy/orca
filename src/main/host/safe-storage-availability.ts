import { safeStorage } from 'electron'
import {
  SafeStorageWithheldError,
  credentialPersistenceWithheldReason,
  withholdCredentialPersistence
} from './credential-persistence-policy'

export {
  SafeStorageWithheldError,
  ZANGAI_PREVIEW_SECRET_STORAGE_DISABLED_REASON
} from './credential-persistence-policy'

/** Withhold synchronous safeStorage calls after a probe finds an unreachable keychain, avoiding headless prompt hangs. */
export const withholdSafeStorage = withholdCredentialPersistence

export function safeStorageWithheldReason(): string | null {
  return credentialPersistenceWithheldReason()
}

/** `safeStorage` behind the run-wide withhold; use this, never `electron.safeStorage`. */
export const guardedSafeStorage = {
  isEncryptionAvailable(): boolean {
    return credentialPersistenceWithheldReason() === null && safeStorage.isEncryptionAvailable()
  },
  async isAsyncEncryptionAvailable(): Promise<boolean> {
    if (credentialPersistenceWithheldReason() !== null) {
      return false
    }
    return typeof safeStorage.isAsyncEncryptionAvailable === 'function'
      ? await safeStorage.isAsyncEncryptionAvailable()
      : safeStorage.isEncryptionAvailable()
  },
  encryptString(plainText: string): Buffer {
    const withheldReason = credentialPersistenceWithheldReason()
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    return safeStorage.encryptString(plainText)
  },
  async encryptStringAsync(plainText: string): Promise<Buffer> {
    const withheldReason = credentialPersistenceWithheldReason()
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    return typeof safeStorage.encryptStringAsync === 'function'
      ? await safeStorage.encryptStringAsync(plainText)
      : safeStorage.encryptString(plainText)
  },
  decryptString(cipher: Buffer): string {
    const withheldReason = credentialPersistenceWithheldReason()
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    return safeStorage.decryptString(cipher)
  },
  async decryptStringAsync(cipher: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> {
    const withheldReason = credentialPersistenceWithheldReason()
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    if (typeof safeStorage.decryptStringAsync === 'function') {
      return await safeStorage.decryptStringAsync(cipher)
    }
    return { result: safeStorage.decryptString(cipher), shouldReEncrypt: false }
  },
  async isStrictAsyncEncryptionAvailable(): Promise<boolean> {
    if (
      credentialPersistenceWithheldReason() !== null ||
      typeof safeStorage.isAsyncEncryptionAvailable !== 'function' ||
      typeof safeStorage.encryptStringAsync !== 'function' ||
      typeof safeStorage.decryptStringAsync !== 'function'
    ) {
      return false
    }
    return await safeStorage.isAsyncEncryptionAvailable()
  },
  async encryptStringStrictAsync(plainText: string): Promise<Buffer> {
    const withheldReason = credentialPersistenceWithheldReason()
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    if (typeof safeStorage.encryptStringAsync !== 'function') {
      throw new Error('secrets_unavailable: async encryption is unavailable')
    }
    return await safeStorage.encryptStringAsync(plainText)
  },
  async decryptStringStrictAsync(
    cipher: Buffer
  ): Promise<{ result: string; shouldReEncrypt: boolean }> {
    const withheldReason = credentialPersistenceWithheldReason()
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    if (typeof safeStorage.decryptStringAsync !== 'function') {
      throw new Error('secrets_unavailable: async decryption is unavailable')
    }
    return await safeStorage.decryptStringAsync(cipher)
  }
}
