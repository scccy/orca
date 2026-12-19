import type { Bot } from '../../shared/bot-types'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { MemoryProviderRegistry } from './memory-provider-registry'
import { readDispatchRecord, resolveDispatchCreatorBotId } from './memory-dispatch-identity'
import type { ScopeResolverDeps } from './scope-resolver'

export type ProviderLinkBinding = {
  providerId: string
  botConfig?: Record<string, unknown>
}

/** Asks the active provider whether this bot is actually linked to a KB for the project. Fail closed. */
export async function resolveProviderProjectLink(
  registry: MemoryProviderRegistry,
  bot: Bot,
  projectKey: string,
  binding?: ProviderLinkBinding
): Promise<'ro' | 'rw' | null> {
  if (!bot.externalMemory?.on) {
    return null
  }
  const providerId = binding?.providerId ?? bot.externalMemory.providerId
  if (!providerId) {
    return null
  }
  const botConfig = binding ? (binding.botConfig ?? {}) : (bot.externalMemory.botConfig ?? {})
  let entry
  try {
    entry = await registry.getActiveProvider(providerId)
  } catch {
    return null
  }
  if (!entry || entry.provider.descriptor.capabilities.sharedKnowledgeBase !== true) {
    return null
  }
  const listLinkedKBs = entry.provider.sharedKnowledge?.listLinkedKBs
  if (!listLinkedKBs) {
    return null
  }
  try {
    const auth = await registry.resolveAuthFor(providerId, bot.id)
    const kbs = await withTimeout(
      Promise.resolve(
        listLinkedKBs({
          botId: bot.id,
          projectKey,
          adminConfig: auth.adminConfig,
          adminSecrets: auth.adminSecrets,
          botConfig
        })
      ),
      Math.min(entry.recallTimeoutMs, 3000),
      null
    )
    if (!Array.isArray(kbs)) {
      return null
    }
    return kbs.some((kb) => kb.projectKey === projectKey && kb.linkedBotIds.includes(bot.id))
      ? 'ro'
      : null
  } catch {
    return null
  }
}

/** Resolves a structured worker's bot only from a real, non-worker creator chat. */
export function resolveDispatchBotIdFor(
  deps: Pick<ScopeResolverDeps, 'bots' | 'getOrchestrationDb' | 'getSessionRecord'>,
  dispatchId: string,
  options?: { allowSettled?: boolean }
): string | null {
  const record = readDispatchRecord(deps, dispatchId)
  if (!record) {
    return null
  }
  if (
    !options?.allowSettled &&
    record.status !== '' &&
    record.status !== 'pending' &&
    record.status !== 'dispatched'
  ) {
    return null
  }
  return resolveDispatchCreatorBotId(deps, record.creatorOrcaSessionId)
}
