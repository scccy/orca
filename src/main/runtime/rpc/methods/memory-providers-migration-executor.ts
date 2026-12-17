import { randomUUID } from 'node:crypto'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { redactMemoryProviderSecrets } from '../../../../shared/memory-providers/memory-provider-diagnostics'
import type {
  MemoryProviderMigrationBotResult,
  MemoryProviderMigrationFailureKind,
  MemoryProviderMigrationRecallVerification
} from '../../../../shared/memory-providers/memory-provider-rpc-types'
import type { RegisteredMemoryProviderEntry } from '../../../memory-providers/memory-provider-registry'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { buildMemoryProviderRedactionOptions } from './memory-providers-provisioning'
import { verifyMigrationRecall } from './memory-providers-migration-recall'
import {
  buildMigrationAuthorization,
  classifyMigrationError,
  isBotAuthorizedForProvider,
  isRecord,
  migrationVerification,
  previewTokenHash,
  MIGRATION_WRITE_TIMEOUT_MS
} from './memory-providers-migration-preview-state'
import {
  checkMigrationSource,
  migrationErrorMessage
} from './memory-providers-migration-source-check'

export async function migrateBotForProvider(input: {
  service: MemoryProviderService
  entry: RegisteredMemoryProviderEntry
  providerId: string
  botId: string
  previewToken: string
}): Promise<MemoryProviderMigrationBotResult> {
  const { service, entry, providerId, botId, previewToken } = input
  const tokenHash = previewTokenHash(previewToken)
  const botName = (): string => service.getBot(botId)?.name ?? botId
  const reject = (
    failureKind: MemoryProviderMigrationFailureKind,
    message: string,
    recallVerification?: MemoryProviderMigrationRecallVerification
  ): MemoryProviderMigrationBotResult => ({
    botId,
    botName: botName(),
    status: 'failed',
    failureKind,
    message,
    ...(recallVerification ? { recallVerification } : {}),
    retryable: true
  })

  const latestBot = service.getBot(botId)
  if (!latestBot || !isBotAuthorizedForProvider(latestBot, providerId)) {
    const name = latestBot?.name ?? botId
    return reject(
      'not_authorized',
      `Bot "${name}" is not authorized for memory provider "${providerId}"`
    )
  }
  const state = await service.configStore.getMigration(providerId, botId)
  if (
    !state ||
    state.status !== 'previewed' ||
    !state.previewTokenHash ||
    state.expiresAt === undefined ||
    !state.sourceDigest ||
    !state.targetFingerprint
  ) {
    return reject(
      'stale_preview',
      `No pending migration preview for bot "${latestBot.name}" on "${providerId}"`
    )
  }
  if (state.claimToken || state.previewTokenHash !== tokenHash) {
    return reject(
      'stale_preview',
      `Migration preview token is no longer valid for bot "${latestBot.name}"`
    )
  }
  if (Date.now() > state.expiresAt) {
    return reject(
      'expired_preview',
      `Migration preview expired for bot "${latestBot.name}"; preview again`
    )
  }
  const initialCheck = await checkMigrationSource({ service, entry, providerId, bot: latestBot })
  if (!initialCheck.ok) {
    return reject(initialCheck.failureKind, initialCheck.message)
  }
  if (initialCheck.source.totalFiles === 0) {
    return reject('no_source', `Bot "${latestBot.name}" has no native memory to migrate`)
  }
  if (
    initialCheck.source.digest !== state.sourceDigest ||
    initialCheck.targetFingerprint !== state.targetFingerprint
  ) {
    return reject(
      'stale_preview',
      `Native memory source or provider target changed since preview for bot "${latestBot.name}"; preview again`
    )
  }

  const claimToken = randomUUID()
  const claim = await service.configStore.claimMigration(providerId, botId, {
    previewTokenHash: tokenHash,
    claimToken,
    now: Date.now()
  })
  if (claim.status === 'rejected') {
    if (claim.reason === 'expired') {
      return reject(
        'expired_preview',
        `Migration preview expired for bot "${latestBot.name}"; preview again`
      )
    }
    return reject(
      'stale_preview',
      claim.reason === 'not_previewed'
        ? `No pending migration preview for bot "${latestBot.name}" on "${providerId}"`
        : `Migration preview token is no longer valid for bot "${latestBot.name}"`
    )
  }
  const claimed = claim.record
  const failClaimed = async (
    failureKind: MemoryProviderMigrationFailureKind,
    message: string,
    recallVerification?: MemoryProviderMigrationRecallVerification
  ): Promise<MemoryProviderMigrationBotResult> => {
    await service.configStore.failMigration(providerId, botId, {
      claimToken,
      message,
      now: Date.now(),
      ...(recallVerification ? { recallVerified: recallVerification.verified } : {})
    })
    return reject(failureKind, message, recallVerification)
  }

  let redaction: ReturnType<typeof buildMemoryProviderRedactionOptions>
  let ctx
  try {
    const auth = await service.registry.resolveAuthFor(providerId, botId)
    redaction = buildMemoryProviderRedactionOptions(entry, auth)
    ctx = (await service.resolveBotScope({ botId })).ctx
  } catch (error) {
    return failClaimed('provider_error', migrationErrorMessage(error))
  }

  const authorization = buildMigrationAuthorization({
    providerId,
    botId,
    sourceDigest: claimed.sourceDigest ?? state.sourceDigest
  })
  let filesImported = 0
  let charsImported = 0
  const writeTimeoutMs = Math.max(entry.retainTimeoutMs, MIGRATION_WRITE_TIMEOUT_MS)
  for (let index = 0; ; index += 1) {
    const check = await checkMigrationSource({
      service,
      entry,
      providerId,
      bot: service.getBot(botId) ?? latestBot
    })
    if (!check.ok) {
      return failClaimed(check.failureKind, check.message)
    }
    if (
      check.source.digest !== claimed.sourceDigest ||
      check.targetFingerprint !== claimed.targetFingerprint
    ) {
      return failClaimed(
        'stale_preview',
        `Native memory source or provider target changed since preview for bot "${check.bot.name}"; preview again`
      )
    }
    if (check.source.totalFiles === 0) {
      return failClaimed('no_source', `Bot "${check.bot.name}" has no native memory to migrate`)
    }
    const file = check.source.files[index]
    if (!file) {
      break
    }
    let outcome: unknown
    let writeError: unknown
    let auth
    try {
      auth = await service.registry.resolveAuthFor(providerId, botId)
    } catch (error) {
      return failClaimed(
        'provider_error',
        redactMemoryProviderSecrets(migrationErrorMessage(error), redaction)
      )
    }
    const resolvedAuth = { ...auth, botConfig: check.bot.externalMemory?.botConfig ?? {} }
    const writeRedaction = buildMemoryProviderRedactionOptions(entry, auth)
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
      const message = redactMemoryProviderSecrets(migrationErrorMessage(writeError), writeRedaction)
      return failClaimed(classifyMigrationError(message), message)
    }
    if (!isRecord(outcome) || outcome.ok !== true) {
      return failClaimed(
        'provider_error',
        `Memory provider "${providerId}" did not accept file "${file.path}" for bot "${check.bot.name}"`
      )
    }
    filesImported += 1
    charsImported += file.chars
  }

  const finalCheck = await checkMigrationSource({
    service,
    entry,
    providerId,
    bot: service.getBot(botId) ?? latestBot
  })
  if (!finalCheck.ok) {
    return failClaimed(finalCheck.failureKind, finalCheck.message)
  }
  if (
    finalCheck.source.digest !== claimed.sourceDigest ||
    finalCheck.targetFingerprint !== claimed.targetFingerprint
  ) {
    return failClaimed(
      'stale_preview',
      `Native memory source or provider target changed since preview for bot "${finalCheck.bot.name}"; preview again`
    )
  }
  let recallAuth
  try {
    recallAuth = await service.registry.resolveAuthFor(providerId, botId)
  } catch (error) {
    return failClaimed(
      'provider_error',
      redactMemoryProviderSecrets(migrationErrorMessage(error), redaction)
    )
  }
  const recall = await verifyMigrationRecall({
    entry,
    ctx,
    files: finalCheck.source.files,
    auth: { ...recallAuth, botConfig: finalCheck.bot.externalMemory?.botConfig ?? {} },
    authorization
  })
  if (!recall.ok) {
    const recallRedaction = buildMemoryProviderRedactionOptions(entry, recallAuth)
    const message =
      recall.error !== undefined
        ? redactMemoryProviderSecrets(migrationErrorMessage(recall.error), recallRedaction)
        : `Recall verification did not return migrated content for bot "${finalCheck.bot.name}"`
    return failClaimed(
      'recall_unverified',
      message,
      migrationVerification(false, recall.matchedCount)
    )
  }
  const completed = await service.configStore.completeMigration(providerId, botId, {
    claimToken,
    filesImported,
    charsImported,
    now: Date.now()
  })
  if (!completed) {
    return reject(
      'stale_preview',
      `Migration preview token is no longer valid for bot "${finalCheck.bot.name}"`
    )
  }
  return {
    botId,
    botName: finalCheck.bot.name,
    status: 'migrated',
    filesImported,
    charsImported,
    recallVerification: migrationVerification(true, recall.matchedCount),
    retryable: false
  }
}
