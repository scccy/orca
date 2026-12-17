import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export const MEMORY_PROVIDER_MIGRATION_STATUSES = [
  'previewed',
  'completed',
  'failed',
  'cancelled'
] as const
export type MemoryProviderMigrationStatus = (typeof MEMORY_PROVIDER_MIGRATION_STATUSES)[number]

export const MemoryProviderMigrationRecordSchema = lazyZodSchema(() =>
  z.object({
    status: z.enum(MEMORY_PROVIDER_MIGRATION_STATUSES),
    previewTokenHash: z.string().min(1).optional(),
    claimToken: z.string().min(1).optional(),
    expiresAt: z.number().optional(),
    sourceDigest: z.string().min(1).optional(),
    targetFingerprint: z.string().min(1).optional(),
    filesImported: z.number().int().nonnegative().optional(),
    charsImported: z.number().int().nonnegative().optional(),
    recallVerified: z.boolean().optional(),
    message: z.string().optional(),
    confirmed: z.boolean().optional(),
    updatedAt: z.number()
  })
)

export type MemoryProviderMigrationRecord = {
  status: MemoryProviderMigrationStatus
  previewTokenHash?: string
  claimToken?: string
  expiresAt?: number
  sourceDigest?: string
  targetFingerprint?: string
  filesImported?: number
  charsImported?: number
  recallVerified?: boolean
  message?: string
  confirmed?: boolean
  updatedAt: number
}

export type MemoryProviderMigrationMap = Record<string, MemoryProviderMigrationRecord>

export type MemoryProviderMigrationPreviewWriteInput =
  | {
      kind: 'ready'
      previewTokenHash: string
      expiresAt: number
      sourceDigest: string
      targetFingerprint: string
    }
  | { kind: 'blocked' }

export type MemoryProviderMigrationPreviewWriteResult =
  | { status: 'saved'; record: MemoryProviderMigrationRecord }
  | { status: 'already_migrated'; record: MemoryProviderMigrationRecord }
  | { status: 'claim_in_progress'; record: MemoryProviderMigrationRecord }
  | { status: 'blocked'; record: MemoryProviderMigrationRecord | null }
  | { status: 'cancelled'; record: MemoryProviderMigrationRecord }

export function memoryProviderMigrationKey(providerId: string, botId: string): string {
  return `${providerId}\u0000${botId}`
}

export type MemoryProviderMigrationClaimRejection =
  | 'not_previewed'
  | 'token_mismatch'
  | 'already_claimed'
  | 'expired'

export type MemoryProviderMigrationClaimResult =
  | {
      status: 'claimed'
      claimToken: string
      record: MemoryProviderMigrationRecord
    }
  | {
      status: 'rejected'
      reason: MemoryProviderMigrationClaimRejection
    }

function reject(reason: MemoryProviderMigrationClaimRejection): {
  result: MemoryProviderMigrationClaimResult
} {
  return { result: { status: 'rejected', reason } }
}

export function claimMigrationRecord(
  migrations: MemoryProviderMigrationMap | undefined,
  providerId: string,
  botId: string,
  input: { previewTokenHash: string; claimToken: string; now: number }
): { result: MemoryProviderMigrationClaimResult; migrations?: MemoryProviderMigrationMap } {
  const key = memoryProviderMigrationKey(providerId, botId)
  const current = migrations?.[key]
  if (
    !current ||
    current.status !== 'previewed' ||
    !current.previewTokenHash ||
    current.expiresAt === undefined ||
    !current.sourceDigest ||
    !current.targetFingerprint
  ) {
    return reject('not_previewed')
  }
  if (current.previewTokenHash !== input.previewTokenHash) {
    return reject('token_mismatch')
  }
  if (current.claimToken) {
    return reject('already_claimed')
  }
  if (input.now > current.expiresAt) {
    return reject('expired')
  }
  const claimed: MemoryProviderMigrationRecord = {
    ...current,
    claimToken: input.claimToken,
    updatedAt: input.now
  }
  return {
    result: { status: 'claimed', claimToken: input.claimToken, record: { ...claimed } },
    migrations: { ...migrations, [key]: claimed }
  }
}

export function completeMigrationRecord(
  migrations: MemoryProviderMigrationMap | undefined,
  providerId: string,
  botId: string,
  input: { claimToken: string; filesImported: number; charsImported: number; now: number }
): { completed: boolean; migrations?: MemoryProviderMigrationMap } {
  const key = memoryProviderMigrationKey(providerId, botId)
  const current = migrations?.[key]
  if (!current || current.status !== 'previewed' || current.claimToken !== input.claimToken) {
    return { completed: false }
  }
  return {
    completed: true,
    migrations: {
      ...migrations,
      [key]: {
        status: 'completed',
        sourceDigest: current.sourceDigest,
        targetFingerprint: current.targetFingerprint,
        filesImported: input.filesImported,
        charsImported: input.charsImported,
        recallVerified: true,
        confirmed: true,
        updatedAt: input.now
      }
    }
  }
}

export function failMigrationRecord(
  migrations: MemoryProviderMigrationMap | undefined,
  providerId: string,
  botId: string,
  input: {
    claimToken: string
    message: string
    recallVerified?: boolean
    now: number
  }
): { failed: boolean; migrations?: MemoryProviderMigrationMap } {
  const key = memoryProviderMigrationKey(providerId, botId)
  const current = migrations?.[key]
  if (!current || current.status !== 'previewed' || current.claimToken !== input.claimToken) {
    return { failed: false }
  }
  return {
    failed: true,
    migrations: {
      ...migrations,
      [key]: {
        status: 'failed',
        message: input.message,
        ...(input.recallVerified !== undefined ? { recallVerified: input.recallVerified } : {}),
        updatedAt: input.now
      }
    }
  }
}

export function cancelMigrationRecords(
  migrations: MemoryProviderMigrationMap | undefined,
  providerId: string,
  botIds: readonly string[] | undefined,
  now: number
): { cancelled: string[]; migrations: MemoryProviderMigrationMap } {
  const next = { ...migrations }
  const cancelled: string[] = []
  const filter = botIds ? new Set(botIds) : null
  const prefix = `${providerId}\u0000`
  for (const [key, record] of Object.entries(next)) {
    if (
      !key.startsWith(prefix) ||
      (record.status === 'previewed' && record.claimToken !== undefined) ||
      (record.status !== 'previewed' && record.status !== 'failed' && record.status !== 'completed')
    ) {
      continue
    }
    const botId = key.slice(prefix.length)
    if (filter && !filter.has(botId)) {
      continue
    }
    next[key] = { status: 'cancelled', updatedAt: now }
    cancelled.push(botId)
  }
  return { cancelled, migrations: next }
}

export function applyMigrationPreviewRecord(
  migrations: MemoryProviderMigrationMap | undefined,
  providerId: string,
  botId: string,
  input: MemoryProviderMigrationPreviewWriteInput,
  now: number
): {
  result: MemoryProviderMigrationPreviewWriteResult
  migrations?: MemoryProviderMigrationMap
} {
  const key = memoryProviderMigrationKey(providerId, botId)
  const existing = migrations?.[key] ?? null
  if (existing?.status === 'previewed' && existing.claimToken !== undefined) {
    return { result: { status: 'claim_in_progress', record: { ...existing } } }
  }
  if (input.kind === 'blocked') {
    if (existing?.status === 'previewed' && existing.confirmed !== true) {
      const cancelled: MemoryProviderMigrationRecord = { status: 'cancelled', updatedAt: now }
      return {
        result: { status: 'cancelled', record: cancelled },
        migrations: { ...migrations, [key]: cancelled }
      }
    }
    return {
      result: { status: 'blocked', record: existing ? { ...existing } : null }
    }
  }
  if (
    existing?.status === 'completed' &&
    existing.recallVerified === true &&
    existing.sourceDigest === input.sourceDigest &&
    existing.targetFingerprint === input.targetFingerprint
  ) {
    return { result: { status: 'already_migrated', record: { ...existing } } }
  }
  const keepConfirmed =
    existing !== null &&
    (existing.confirmed === true || existing.status === 'failed' || existing.status === 'completed')
  const record: MemoryProviderMigrationRecord = {
    status: 'previewed',
    previewTokenHash: input.previewTokenHash,
    expiresAt: input.expiresAt,
    sourceDigest: input.sourceDigest,
    targetFingerprint: input.targetFingerprint,
    ...(keepConfirmed ? { confirmed: true } : {}),
    updatedAt: now
  }
  return {
    result: { status: 'saved', record: { ...record } },
    migrations: { ...migrations, [key]: record }
  }
}
