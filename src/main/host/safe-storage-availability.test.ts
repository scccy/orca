import { expect, it, vi } from 'vitest'

const electronSafeStorage = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn(() => true),
  encryptString: vi.fn(() => Buffer.from('cipher'))
}))

vi.mock('electron', () => ({ safeStorage: electronSafeStorage }))

import { guardedSafeStorage, withholdSafeStorage } from './safe-storage-availability'
import { assertCredentialPersistenceAllowed } from './credential-persistence-policy'

it('withholds Keychain calls and refuses credential persistence without plaintext fallback', () => {
  withholdSafeStorage('preview credentials disabled')

  expect(guardedSafeStorage.isEncryptionAvailable()).toBe(false)
  expect(electronSafeStorage.isEncryptionAvailable).not.toHaveBeenCalled()
  expect(() => assertCredentialPersistenceAllowed()).toThrow(
    'secrets_unavailable: preview credentials disabled'
  )
  expect(() => guardedSafeStorage.encryptString('secret')).toThrow(
    'secrets_unavailable: preview credentials disabled'
  )
  expect(electronSafeStorage.encryptString).not.toHaveBeenCalled()
})
