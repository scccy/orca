import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type {
  MemoryProviderMigrationAuthorization,
  MemoryProviderResolvedAuth
} from '../../../../shared/memory-providers/memory-provider-interface'
import type { MemoryScopeContext } from '../../../../shared/memory-providers/memory-provider-schemas'
import type { NativeMemorySource } from '../../../memory-providers/memory-migration-source'
import {
  deriveRecallExpectedMarkers,
  deriveRecallTopic,
  verifyRecallMatchesMarkers
} from '../../../memory-providers/memory-migration-source'
import type { RegisteredMemoryProviderEntry } from '../../../memory-providers/memory-provider-registry'
import { isRecord } from './memory-providers-migration-preview-state'

export async function verifyMigrationRecall(input: {
  entry: RegisteredMemoryProviderEntry
  ctx: MemoryScopeContext
  files: NativeMemorySource['files']
  auth: MemoryProviderResolvedAuth
  authorization: MemoryProviderMigrationAuthorization
}): Promise<{ ok: boolean; matchedCount: number; error?: unknown }> {
  const { entry, ctx, files, auth, authorization } = input
  const topic = deriveRecallTopic(files)
  const markers = deriveRecallExpectedMarkers(files, topic)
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
  if (!topic || markers.length === 0 || !verifyRecallMatchesMarkers(items, markers)) {
    return {
      ok: false,
      matchedCount: items.length,
      ...(recallError !== undefined ? { error: recallError } : {})
    }
  }
  return { ok: true, matchedCount: items.length }
}
