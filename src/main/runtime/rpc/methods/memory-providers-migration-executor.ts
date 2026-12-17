import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { redactMemoryProviderSecrets } from '../../../../shared/memory-providers/memory-provider-diagnostics'
import type {
  MemoryProviderMigrationBotResult,
  MemoryProviderMigrationFailureKind,
  MemoryProviderMigrationRecallVerification
} from '../../../../shared/memory-providers/memory-provider-rpc-types'
import type { Bot } from '../../../../shared/bot-types'
import {
  deriveRecallProbe,
  readNativeMemorySource,
  verifyRecallContainsProbe,
  type NativeMemorySource
} from '../../../memory-providers/memory-migration-source'
import type { RegisteredMemoryProviderEntry } from '../../../memory-providers/memory-provider-registry'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { buildMemoryProviderRedactionOptions } from './memory-providers-provisioning'
import {
  buildMigrationAuthorization,
  classifyMigrationError,
  computeTargetFingerprint,
  isBotAuthorizedForProvider,
  isRecord,
  migrationVerification,
  previewTokenHash,
  MIGRATION_WRITE_TIMEOUT_MS
} from './memory-providers-migration-preview-state'

export async function migrateBotForProvider(input: {
  service: MemoryProviderService
  entry: RegisteredMemoryProviderEntry
  providerId: string
  bot: Bot
  previewToken: string
}): Promise<MemoryProviderMigrationBotResult> {
  const { service, entry, providerId, bot, previewToken } = input
  const fail = async (
    failureKind: MemoryProviderMigrationFailureKind,
    message: string,
    recallVerification?: MemoryProviderMigrationRecallVerification
  ): Promise<MemoryProviderMigrationBotResult> => {
    await service.configStore.setMigration(providerId, bot.id, {
      status: 'failed',
      message,
      confirmed: true,
      updatedAt: Date.now()
    })
    return {
      botId: bot.id,
      botName: bot.name,
      status: 'failed',
      failureKind,
      message,
      ...(recallVerification ? { recallVerification } : {}),
      retryable: true
    }
  }
  if (!isBotAuthorizedForProvider(bot, providerId)) {
    return fail(
      'not_authorized',
      `Bot "${bot.name}" is not authorized for memory provider "${providerId}"`
    )
  }
  const state = await service.configStore.getMigration(providerId, bot.id)
  if (
    !state ||
    state.status !== 'previewed' ||
    !state.previewTokenHash ||
    !state.expiresAt ||
    !state.sourceDigest ||
    !state.targetFingerprint
  ) {
    return fail(
      'stale_preview',
      `No pending migration preview for bot "${bot.name}" on "${providerId}"`
    )
  }
  if (state.previewTokenHash !== previewTokenHash(previewToken)) {
    return fail('stale_preview', `Migration preview token is no longer valid for bot "${bot.name}"`)
  }
  if (Date.now() > state.expiresAt) {
    return fail('expired_preview', `Migration preview expired for bot "${bot.name}"; preview again`)
  }
  await service.configStore.setMigration(providerId, bot.id, {
    ...state,
    confirmed: true,
    updatedAt: Date.now()
  })
  if (!(await service.isBotFolderContained(bot))) {
    return fail(
      'source_unreadable',
      `Native memory source escapes the bot home root for "${bot.name}"`
    )
  }
  let source: NativeMemorySource
  try {
    source = await readNativeMemorySource(service.botFolder(bot))
  } catch {
    return fail('source_unreadable', `Native memory source could not be read for "${bot.name}"`)
  }
  const targetFingerprint = await computeTargetFingerprint(service, entry, providerId, bot)
  if (source.digest !== state.sourceDigest || targetFingerprint !== state.targetFingerprint) {
    return fail(
      'stale_preview',
      `Native memory source or provider target changed since preview for bot "${bot.name}"; preview again`
    )
  }
  if (source.totalFiles === 0) {
    return fail('no_source', `Bot "${bot.name}" has no native memory to migrate`)
  }
  const auth = await service.registry.resolveAuthFor(providerId, bot.id)
  const botConfig = bot.externalMemory?.botConfig ?? {}
  const resolvedAuth = { ...auth, botConfig }
  const redaction = buildMemoryProviderRedactionOptions(entry, auth)
  const authorization = buildMigrationAuthorization({
    providerId,
    botId: bot.id,
    sourceDigest: state.sourceDigest
  })
  let ctx
  try {
    ctx = (await service.resolveBotScope({ botId: bot.id })).ctx
  } catch (error) {
    const message = redactMemoryProviderSecrets(
      error instanceof Error ? error.message : String(error),
      redaction
    )
    return fail('provider_error', message)
  }
  let filesImported = 0
  let charsImported = 0
  const writeTimeoutMs = Math.max(entry.retainTimeoutMs, MIGRATION_WRITE_TIMEOUT_MS)
  for (const file of source.files) {
    let outcome: unknown
    let writeError: unknown
    outcome = await withTimeout(
      entry.provider
        .write({
          ctx,
          content: file.text,
          uri: `native-memory/${file.path}`,
          title: `Native memory: ${file.path}`,
          metadata: {
            source: 'native-memory',
            path: file.path,
            sha256: file.sha256
          },
          auth: resolvedAuth,
          authorization
        })
        .catch((error: unknown) => {
          writeError = error
          return null
        }),
      writeTimeoutMs,
      null
    )
    if (writeError) {
      const message = redactMemoryProviderSecrets(
        writeError instanceof Error ? writeError.message : String(writeError),
        redaction
      )
      return fail(classifyMigrationError(message), message)
    }
    if (!isRecord(outcome) || outcome.ok !== true) {
      return fail(
        'provider_error',
        `Memory provider "${providerId}" did not accept file "${file.path}" for bot "${bot.name}"`
      )
    }
    filesImported += 1
    charsImported += file.chars
  }
  const probe = deriveRecallProbe(source.files)
  let recallResult: unknown
  let recallError: unknown
  recallResult = await withTimeout(
    entry.provider
      .recall({
        ctx,
        query: probe,
        maxItems: 10,
        auth: resolvedAuth,
        authorization
      })
      .catch((error: unknown) => {
        recallError = error
        return null
      }),
    Math.max(entry.recallTimeoutMs, 5_000),
    null
  )
  if (recallError) {
    const message = redactMemoryProviderSecrets(
      recallError instanceof Error ? recallError.message : String(recallError),
      redaction
    )
    return fail('recall_unverified', message, migrationVerification(false, 0))
  }
  const rawItems =
    isRecord(recallResult) && Array.isArray(recallResult.items) ? recallResult.items : []
  const items = rawItems.flatMap((item) =>
    isRecord(item) && typeof item.content === 'string' ? [{ ...item, content: item.content }] : []
  )
  if (!verifyRecallContainsProbe(items, probe)) {
    return fail(
      'recall_unverified',
      `Recall verification did not return migrated content for bot "${bot.name}"`,
      migrationVerification(false, items.length)
    )
  }
  await service.configStore.setMigration(providerId, bot.id, {
    status: 'completed',
    sourceDigest: state.sourceDigest,
    targetFingerprint: state.targetFingerprint,
    filesImported,
    charsImported,
    recallVerified: true,
    confirmed: true,
    updatedAt: Date.now()
  })
  return {
    botId: bot.id,
    botName: bot.name,
    status: 'migrated',
    filesImported,
    charsImported,
    recallVerification: migrationVerification(true, items.length),
    retryable: false
  }
}
