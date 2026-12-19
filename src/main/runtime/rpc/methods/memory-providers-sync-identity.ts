import type { Bot } from '../../../../shared/bot-types'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { InvalidArgumentError } from '../core'

export type SyncDirectoryIdentity = {
  directoryKey: string
  repoRoot: string
}

export async function resolveSyncDirectoryIdentity(
  service: MemoryProviderService,
  directory: string
): Promise<SyncDirectoryIdentity> {
  const resolved = await service.scopeResolver.resolveProjectKeyForDirectory(directory)
  return { directoryKey: resolved.projectKey, repoRoot: resolved.repoRoot }
}

export async function assertSyncDirectoryOwnership(
  service: MemoryProviderService,
  bot: Bot | undefined,
  projectKey: string,
  identity: SyncDirectoryIdentity
): Promise<void> {
  if (!bot) {
    // Owner sync without a bot target can only verify the directory's canonical project key.
    if (projectKey !== identity.directoryKey) {
      throw new InvalidArgumentError(`Directory does not belong to project "${projectKey}"`)
    }
    return
  }
  const keys = await service.botProjectKeys(bot)
  const directoryBelongs = keys.includes(identity.directoryKey)
  const projectMatches = projectKey === identity.directoryKey || projectKey === bot.projectId
  if (!directoryBelongs || !projectMatches) {
    throw new InvalidArgumentError(
      `Directory does not belong to project "${projectKey}" for bot "${bot.id}"`
    )
  }
}
