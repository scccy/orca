import { useState } from 'react'
import { toast } from 'sonner'
import type {
  MemoryProviderPrBotProject,
  PublicMemoryProviderInfo,
  SharedKnowledgeProjectKbInfo
} from '../../../../../../shared/memory-providers'
import {
  bindMemoryProjectKb,
  revokeMemoryPrBotProject,
  unbindMemoryProjectKb
} from '@/runtime/memory-providers/memory-providers-client'
import type { Translate } from './bot-drawer-model'
import type { MemoryV2Data } from './use-memory-v2-data'
import type { BankEntry } from './memory-v2-banks'
import { assertSavedProjectBanks } from './memory-v2-bank-readback'

type BankOp = { kind: 'bind' | 'unbind'; botId: string; botName: string; bankId: string }

export function useBankPickerSave(args: {
  data: MemoryV2Data
  kb: SharedKnowledgeProjectKbInfo | undefined
  provider: PublicMemoryProviderInfo | undefined
  entries: readonly BankEntry[]
  picked: ReadonlySet<string>
  existingSet: ReadonlySet<string>
  readinessByBot: ReadonlyMap<string, boolean>
  managers: readonly MemoryProviderPrBotProject[]
  t: Translate
  onAdvanceToManagers: (projectKey: string) => void
  onClose: () => void
}): {
  busy: boolean
  error: string | null
  clearError: () => void
  confirmUnlink: boolean
  setConfirmUnlink: (open: boolean) => void
  dirty: boolean
  addedCount: number
  removedCount: number
  unresolvedCount: number
  canSubmit: boolean
  submit: () => void
  confirmUnlinkNow: () => void
} {
  const {
    data,
    kb,
    provider,
    entries,
    picked,
    existingSet,
    readinessByBot,
    managers,
    t,
    onAdvanceToManagers,
    onClose
  } = args
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmUnlink, setConfirmUnlink] = useState(false)

  const botNameOf = (botId: string): string =>
    data.bots.find((bot) => bot.id === botId)?.name || botId
  const providerUsable = Boolean(
    provider?.enabled && provider.descriptor.capabilities.sharedKnowledgeBase
  )
  const dirty = picked.size !== existingSet.size || [...picked].some((key) => !existingSet.has(key))
  const addedCount = [...picked].filter((key) => !existingSet.has(key)).length
  const removedCount = [...existingSet].filter((key) => !picked.has(key)).length
  const unresolvedCount = entries.filter((entry) => entry.existing && !entry.selectable).length
  const hasExisting = (kb?.linkedBotIds.length ?? 0) > 0 || existingSet.size > 0
  const unlinkAll = picked.size === 0 && hasExisting
  const canSubmit = Boolean(kb && providerUsable && dirty && !busy)

  const buildOps = (): BankOp[] => {
    if (!kb) {
      return []
    }
    const linked = new Set(kb.linkedBotIds)
    const ops: BankOp[] = []
    for (const entry of entries) {
      if (!entry.selectable || entry.bankId === null) {
        continue
      }
      if (picked.has(entry.key)) {
        if (entry.existing) {
          continue
        }
        const unlinked = entry.botIds.filter((id) => !linked.has(id))
        const botId = unlinked.find((id) => readinessByBot.get(id) === true) ?? unlinked[0]
        if (botId) {
          ops.push({ kind: 'bind', botId, botName: botNameOf(botId), bankId: entry.bankId })
        }
      } else if (entry.existing) {
        const botId = entry.botIds.find((id) => linked.has(id)) ?? entry.botIds[0]
        if (botId) {
          ops.push({ kind: 'unbind', botId, botName: botNameOf(botId), bankId: entry.bankId })
        }
      }
    }
    return ops
  }

  const runSave = async (unlinkEverything: boolean): Promise<void> => {
    if (!kb || !provider || busy) {
      return
    }
    setBusy(true)
    setError(null)
    const providerId = provider.descriptor.id
    const failures: string[] = []
    for (const op of buildOps()) {
      try {
        if (op.kind === 'bind') {
          const result = await bindMemoryProjectKb(data.target, {
            providerId,
            projectKey: kb.projectKey,
            kbId: kb.kbId,
            botId: op.botId,
            permission: 'ro',
            expectedBankId: op.bankId
          })
          if (!result.supported || !result.bound) {
            failures.push(
              t('settings.memory.v2.bindOpFailed', 'Link {{bank}}: {{reason}}', {
                bank: op.bankId,
                reason:
                  result.degradedReason ||
                  t(
                    'settings.memory.v2.bankLinkUnsupported',
                    'Linking memory banks is not supported by this memory plugin.'
                  )
              })
            )
          }
        } else {
          const result = await unbindMemoryProjectKb(data.target, {
            providerId,
            projectKey: kb.projectKey,
            kbId: kb.kbId,
            botId: op.botId,
            expectedBankId: op.bankId
          })
          if (!result.supported || !result.unlinked) {
            failures.push(
              t('settings.memory.v2.unbindOpFailed', 'Unlink {{bank}}: {{reason}}', {
                bank: op.bankId,
                reason:
                  result.degradedReason ||
                  t(
                    'settings.memory.v2.bankLinkUnsupported',
                    'Linking memory banks is not supported by this memory plugin.'
                  )
              })
            )
          }
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        if (op.kind === 'bind') {
          failures.push(
            t('settings.memory.v2.bindOpFailed', 'Link {{bank}}: {{reason}}', {
              bank: op.bankId,
              reason
            })
          )
        } else {
          failures.push(
            t('settings.memory.v2.unlinkOpFailed', 'Unlink {{bank}}: {{reason}}', {
              bank: op.bankId,
              reason
            })
          )
        }
      }
    }
    if (unlinkEverything && managers.length > 0) {
      for (const manager of managers) {
        try {
          await revokeMemoryPrBotProject(data.target, {
            botId: manager.botId,
            projectKey: kb.projectKey
          })
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          failures.push(
            t('settings.memory.v2.revokeManagerFailed', 'Revoke manager {{name}}: {{reason}}', {
              name: botNameOf(manager.botId),
              reason
            })
          )
        }
      }
    }
    try {
      await data.refreshAll()
      if (failures.length > 0) {
        const message = t(
          'settings.memory.v2.bankSavePartial',
          '{{failed}} operation(s) did not succeed; current links were re-read. {{reasons}}',
          { failed: failures.length, reasons: failures.join('；') }
        )
        setError(message)
        toast.error(message)
        return
      }
      try {
        await assertSavedProjectBanks({
          target: data.target,
          providerId,
          bots: data.bots,
          provider,
          kb,
          picked,
          readinessByBot,
          t
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setError(message)
        toast.error(message)
        return
      }
      setConfirmUnlink(false)
      if (unlinkEverything) {
        toast.success(
          t(
            'settings.memory.v2.banksClearedToast',
            'Associations cleared; the project knowledge base was kept'
          )
        )
        onClose()
        return
      }
      toast.success(
        t('settings.memory.v2.banksSavedToast', 'Saved links for {{count}} memory banks', {
          count: picked.size
        })
      )
      if (managers.length === 0) {
        onAdvanceToManagers(kb.projectKey)
      } else {
        onClose()
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  const submit = (): void => {
    if (!canSubmit) {
      return
    }
    if (unlinkAll) {
      setConfirmUnlink(true)
      return
    }
    void runSave(false)
  }

  const confirmUnlinkNow = (): void => {
    if (busy) {
      return
    }
    void runSave(true)
  }

  return {
    busy,
    error,
    clearError: () => setError(null),
    confirmUnlink,
    setConfirmUnlink,
    dirty,
    addedCount,
    removedCount,
    unresolvedCount,
    canSubmit,
    submit,
    confirmUnlinkNow
  }
}
