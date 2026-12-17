import { useRef, useState } from 'react'
import type {
  MemoryProviderMigrationConfirmResult,
  MemoryProviderMigrationPreviewResult,
  PublicMemoryProviderInfo
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  cancelMemoryMigration,
  confirmMemoryMigration,
  previewMemoryMigration
} from '@/runtime/memory-providers/memory-providers-client'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'

export type MemoryMigrationPreviewScope = {
  target: RuntimeClientTarget
  hostId: string
  providerId: string
  botIds: string[]
  result: MemoryProviderMigrationPreviewResult
}

type MigrationUiState = {
  hostId: string
  selectedProviderId: string
  selectedBotIds: string[]
  previewScope: MemoryMigrationPreviewScope | null
  confirmResults: MemoryProviderMigrationConfirmResult | null
  confirmChecked: boolean
  previewing: boolean
  confirming: boolean
  cancelling: boolean
  migrationError: string | null
}

function freshState(hostId: string): MigrationUiState {
  return {
    hostId,
    selectedProviderId: '',
    selectedBotIds: [],
    previewScope: null,
    confirmResults: null,
    confirmChecked: false,
    previewing: false,
    confirming: false,
    cancelling: false,
    migrationError: null
  }
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  const sortedLeft = [...left].sort()
  const sortedRight = [...right].sort()
  return sortedLeft.every((id, index) => id === sortedRight[index])
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useMemoryMigration(
  target: RuntimeClientTarget,
  hostId: string,
  migrationProviders: readonly PublicMemoryProviderInfo[]
) {
  const [stored, setStored] = useState<MigrationUiState>(() => freshState(hostId))
  const current = stored.hostId === hostId ? stored : freshState(hostId)
  const requestSeq = useRef(0)
  const providerId = current.selectedProviderId || migrationProviders[0]?.descriptor.id || ''
  const activeScope =
    current.previewScope &&
    current.previewScope.hostId === hostId &&
    current.previewScope.providerId === providerId &&
    sameIds(current.previewScope.botIds, current.selectedBotIds) &&
    getRuntimeTargetHostId(current.previewScope.target) === hostId
      ? current.previewScope
      : null
  const previews = activeScope?.result ?? null
  const readyPreviews =
    previews?.bots.filter((bot) => bot.status === 'ready' && bot.previewToken) ?? []

  const update = (fn: (state: MigrationUiState) => MigrationUiState): void => {
    setStored((prev) => fn(prev.hostId === hostId ? prev : freshState(hostId)))
  }
  const invalidatePreview = (): void => {
    requestSeq.current += 1
    update((state) => ({
      ...state,
      previewScope: null,
      confirmResults: null,
      confirmChecked: false,
      previewing: false,
      confirming: false,
      migrationError: null
    }))
  }

  const selectProvider = (nextProviderId: string): void => {
    update((state) => ({ ...state, selectedProviderId: nextProviderId, selectedBotIds: [] }))
    invalidatePreview()
  }

  const toggleBot = (botId: string): void => {
    update((state) => ({
      ...state,
      selectedBotIds: state.selectedBotIds.includes(botId)
        ? state.selectedBotIds.filter((id) => id !== botId)
        : [...state.selectedBotIds, botId]
    }))
    invalidatePreview()
  }

  const resetLocal = (): void => {
    invalidatePreview()
  }

  const setConfirmChecked = (checked: boolean): void => {
    update((state) => ({ ...state, confirmChecked: checked }))
  }

  const handlePreview = async (): Promise<void> => {
    if (!providerId || current.selectedBotIds.length === 0) {
      return
    }
    const requestId = requestSeq.current + 1
    requestSeq.current = requestId
    const scope: Omit<MemoryMigrationPreviewScope, 'result'> = {
      target,
      hostId,
      providerId,
      botIds: [...current.selectedBotIds]
    }
    update((state) => ({
      ...state,
      previewScope: null,
      confirmResults: null,
      confirmChecked: false,
      migrationError: null,
      previewing: true
    }))
    try {
      const result = await previewMemoryMigration(scope.target, {
        providerId: scope.providerId,
        botIds: scope.botIds
      })
      if (requestSeq.current !== requestId) {
        return
      }
      update((state) => ({ ...state, previewScope: { ...scope, result }, previewing: false }))
    } catch (error) {
      if (requestSeq.current !== requestId) {
        return
      }
      update((state) => ({ ...state, migrationError: messageOf(error), previewing: false }))
    }
  }

  const handleConfirm = async (): Promise<void> => {
    if (!activeScope || readyPreviews.length === 0 || !current.confirmChecked) {
      return
    }
    const scope = activeScope
    const requestId = requestSeq.current
    update((state) => ({ ...state, confirming: true, migrationError: null }))
    try {
      const result = await confirmMemoryMigration(scope.target, {
        providerId: scope.providerId,
        bots: readyPreviews.map((bot) => ({
          botId: bot.botId,
          previewToken: bot.previewToken!
        }))
      })
      if (requestSeq.current !== requestId) {
        return
      }
      setStored((prev) =>
        prev.hostId === scope.hostId
          ? { ...prev, confirmResults: result, confirmChecked: false, confirming: false }
          : prev
      )
    } catch (error) {
      if (requestSeq.current !== requestId) {
        return
      }
      setStored((prev) =>
        prev.hostId === scope.hostId
          ? { ...prev, migrationError: messageOf(error), confirming: false }
          : prev
      )
    }
  }

  const handleCancel = async (): Promise<void> => {
    if (!activeScope) {
      return
    }
    const scope = activeScope
    const requestId = requestSeq.current
    update((state) => ({ ...state, cancelling: true }))
    try {
      await cancelMemoryMigration(scope.target, {
        providerId: scope.providerId,
        botIds: scope.botIds
      })
      if (requestSeq.current !== requestId) {
        return
      }
      setStored((prev) =>
        prev.hostId === scope.hostId
          ? {
              ...prev,
              previewScope: null,
              confirmChecked: false,
              confirmResults: null,
              cancelling: false
            }
          : prev
      )
    } catch (error) {
      if (requestSeq.current !== requestId) {
        return
      }
      setStored((prev) =>
        prev.hostId === scope.hostId
          ? { ...prev, migrationError: messageOf(error), cancelling: false }
          : prev
      )
    }
  }

  return {
    providerId,
    selectProvider,
    selectedBotIds: current.selectedBotIds,
    toggleBot,
    previews,
    confirmResults: current.confirmResults,
    confirmChecked: current.confirmChecked,
    setConfirmChecked,
    previewing: current.previewing,
    confirming: current.confirming,
    cancelling: current.cancelling,
    migrationError: current.migrationError,
    readyCount: readyPreviews.length,
    resetLocal,
    handlePreview,
    handleConfirm,
    handleCancel
  }
}
