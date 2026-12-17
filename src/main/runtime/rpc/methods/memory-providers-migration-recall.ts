import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type {
  MemoryProviderMigrationAuthorization,
  MemoryProviderResolvedAuth
} from '../../../../shared/memory-providers/memory-provider-interface'
import type { MemoryProviderMigrationFailureKind } from '../../../../shared/memory-providers/memory-provider-rpc-types'
import type { MemoryScopeContext } from '../../../../shared/memory-providers/memory-provider-schemas'
import type { NativeMemorySource } from '../../../memory-providers/memory-migration-source'
import {
  deriveRecallExpectedMarkers,
  deriveRecallTopic,
  verifyRecallMatchesMarkers
} from '../../../memory-providers/memory-migration-source'
import type { RegisteredMemoryProviderEntry } from '../../../memory-providers/memory-provider-registry'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { isRecord } from './memory-providers-migration-preview-state'
import {
  checkMigrationSource,
  migrationSourceMismatch
} from './memory-providers-migration-source-check'

export async function verifyMigrationRecall(input: {
  service: MemoryProviderService
  entry: RegisteredMemoryProviderEntry
  providerId: string
  botId: string
  ctx: MemoryScopeContext
  files: NativeMemorySource['files']
  auth: MemoryProviderResolvedAuth
  authorization: MemoryProviderMigrationAuthorization
  expected: { sourceDigest?: string; targetFingerprint?: string }
}): Promise<
  | { ok: true; matchedCount: number; botName: string }
  | {
      ok: false
      failureKind: MemoryProviderMigrationFailureKind
      matchedCount: number
      message?: string
      error?: unknown
    }
> {
  const { service, entry, providerId, botId, ctx, files, auth, authorization, expected } = input
  const topic = deriveRecallTopic(files)
  const markers = deriveRecallExpectedMarkers(files, topic)
  if (!topic || markers.length === 0) {
    return { ok: false, failureKind: 'recall_unverified', matchedCount: 0 }
  }
  let recallError: unknown
  const recallResult = await withTimeout(
    entry.provider
      .recall({
        ctx,
        query: topic,
        maxItems: 10,
        auth,
        authorization
      })
      .catch((error: unknown) => {
        recallError = error
        return null
      }),
    Math.max(entry.recallTimeoutMs, 5_000),
    null
  )
  const rawItems =
    isRecord(recallResult) && Array.isArray(recallResult.items) ? recallResult.items : []
  const items = rawItems.flatMap((item) =>
    isRecord(item) && typeof item.content === 'string' ? [{ content: item.content }] : []
  )
  if (!verifyRecallMatchesMarkers(items, markers)) {
    return {
      ok: false,
      failureKind: 'recall_unverified',
      matchedCount: items.length,
      ...(recallError !== undefined ? { error: recallError } : {})
    }
  }
  const post = await checkMigrationSource({ service, entry, providerId, botId })
  if (!post.ok) {
    return {
      ok: false,
      failureKind: post.failureKind,
      matchedCount: items.length,
      message: post.message
    }
  }
  const mismatch = migrationSourceMismatch(post, expected)
  if (mismatch) {
    return { ok: false, ...mismatch, matchedCount: items.length }
  }
  return { ok: true, matchedCount: items.length, botName: post.bot.name }
}
