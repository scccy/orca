import type { Bot } from '../../../../../../shared/bot-types'
import type {
  PublicMemoryProviderInfo,
  SharedKnowledgeProjectKbInfo
} from '../../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { listMemoryProjectKbs } from '@/runtime/memory-providers/memory-providers-client'
import { mergeProjectKbLinks } from './memory-v2-helpers'
import { buildBankEntries } from './memory-v2-banks'
import type { Translate } from './bot-drawer-model'

export async function readProjectKbsStrict(
  target: RuntimeClientTarget,
  providerId: string,
  bots: readonly Bot[]
): Promise<SharedKnowledgeProjectKbInfo[]> {
  const base = await listMemoryProjectKbs(target, { providerId })
  if (!base.supported) {
    throw new Error('Project knowledge bases are not supported by the memory provider')
  }
  const perBot = await Promise.all(
    bots.map(async (bot) => {
      const result = await listMemoryProjectKbs(target, { providerId, botId: bot.id })
      if (!result.supported) {
        throw new Error(`Project knowledge bases were not readable for bot "${bot.id}"`)
      }
      return { botId: bot.id, kbs: result.kbs }
    })
  )
  return mergeProjectKbLinks(base.kbs, perBot)
}

export type ProjectBankReadbackCheck = {
  ok: boolean
  reason: 'missing' | 'mismatch' | null
}

export function verifyProjectBankReadback(args: {
  kb: SharedKnowledgeProjectKbInfo | undefined
  bots: readonly Bot[]
  provider: PublicMemoryProviderInfo | undefined
  picked: ReadonlySet<string>
  readinessByBot: ReadonlyMap<string, boolean>
}): ProjectBankReadbackCheck {
  const { kb, bots, provider, picked, readinessByBot } = args
  if (!kb) {
    return { ok: false, reason: 'missing' }
  }
  const entries = buildBankEntries(bots, provider, kb.linkedBotIds, readinessByBot)
  const byKey = new Map(entries.map((entry) => [entry.key, entry]))
  for (const key of picked) {
    const entry = byKey.get(key)
    if (!entry?.selectable || entry.bankId === null || !entry.existing) {
      return { ok: false, reason: 'mismatch' }
    }
  }
  for (const entry of entries) {
    if (entry.selectable && entry.bankId !== null && entry.existing && !picked.has(entry.key)) {
      return { ok: false, reason: 'mismatch' }
    }
  }
  return { ok: true, reason: null }
}

export async function assertSavedProjectBanks(args: {
  target: RuntimeClientTarget
  providerId: string
  bots: readonly Bot[]
  provider: PublicMemoryProviderInfo | undefined
  kb: SharedKnowledgeProjectKbInfo
  picked: ReadonlySet<string>
  readinessByBot: ReadonlyMap<string, boolean>
  t: Translate
}): Promise<void> {
  const { target, providerId, bots, provider, kb, picked, readinessByBot, t } = args
  let readbackKbs: SharedKnowledgeProjectKbInfo[]
  try {
    readbackKbs = await readProjectKbsStrict(target, providerId, bots)
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    throw new Error(
      t('settings.memory.v2.bankReadbackFailed', 'Could not verify the saved links: {{reason}}', {
        reason
      })
    )
  }
  const check = verifyProjectBankReadback({
    kb: readbackKbs.find((entry) => entry.projectKey === kb.projectKey),
    bots,
    provider,
    picked,
    readinessByBot
  })
  if (check.ok) {
    return
  }
  throw new Error(
    check.reason === 'missing'
      ? t(
          'settings.memory.v2.bankReadbackMissing',
          'The project knowledge base could not be found after saving. Try again.'
        )
      : t(
          'settings.memory.v2.bankReadbackMismatch',
          'The saved links do not match your selection. Review the current state and try again.'
        )
  )
}
