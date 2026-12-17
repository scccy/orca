import type { Bot } from '../../../../shared/bot-types'
import type { MemoryProviderMigrationFailureKind } from '../../../../shared/memory-providers/memory-provider-rpc-types'
import {
  readNativeMemorySource,
  type NativeMemorySource
} from '../../../memory-providers/memory-migration-source'
import type { RegisteredMemoryProviderEntry } from '../../../memory-providers/memory-provider-registry'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import {
  computeTargetFingerprint,
  isBotAuthorizedForProvider
} from './memory-providers-migration-preview-state'

export type MigrationSourceCheck =
  | { ok: true; bot: Bot; source: NativeMemorySource; targetFingerprint: string }
  | { ok: false; failureKind: MemoryProviderMigrationFailureKind; message: string }

export function migrationErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function checkMigrationSource(input: {
  service: MemoryProviderService
  entry: RegisteredMemoryProviderEntry
  providerId: string
  bot: Bot
}): Promise<MigrationSourceCheck> {
  const { service, entry, providerId, bot } = input
  if (!isBotAuthorizedForProvider(bot, providerId)) {
    return {
      ok: false,
      failureKind: 'not_authorized',
      message: `Bot "${bot.name}" is not authorized for memory provider "${providerId}"`
    }
  }
  if (!(await service.isBotFolderContained(bot))) {
    return {
      ok: false,
      failureKind: 'source_unreadable',
      message: `Native memory source escapes the bot home root for "${bot.name}"`
    }
  }
  let source: NativeMemorySource
  try {
    source = await readNativeMemorySource(service.botFolder(bot))
  } catch {
    return {
      ok: false,
      failureKind: 'source_unreadable',
      message: `Native memory source could not be read for "${bot.name}"`
    }
  }
  const targetFingerprint = await computeTargetFingerprint(service, entry, providerId, bot)
  return { ok: true, bot, source, targetFingerprint }
}
