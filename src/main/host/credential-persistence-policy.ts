let withheldReason: string | null = null

export const ZANGAI_PREVIEW_SECRET_STORAGE_DISABLED_REASON =
  'Credential storage is disabled in this Zangai preview build.'

export function withholdCredentialPersistence(reason: string): void {
  withheldReason ??= reason
}

export function credentialPersistenceWithheldReason(): string | null {
  return withheldReason
}

export function assertCredentialPersistenceAllowed(): void {
  if (withheldReason !== null) {
    throw new SafeStorageWithheldError(withheldReason)
  }
}

export class SafeStorageWithheldError extends Error {
  constructor(reason: string) {
    super(`secrets_unavailable: ${reason}`)
    this.name = 'SafeStorageWithheldError'
  }
}
