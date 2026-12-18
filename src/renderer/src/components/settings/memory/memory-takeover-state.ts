import { useCallback, useEffect, useRef, useState } from 'react'
import type { MemoryProviderGlobalTakeoverStatus } from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getMemoryGlobalTakeover,
  onMemoryProvidersChanged,
  setMemoryGlobalTakeover
} from '@/runtime/memory-providers/memory-providers-client'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'

type TakeoverUiState = {
  hostId: ExecutionHostId
  takeover: MemoryProviderGlobalTakeoverStatus | null
  error: string | null
  busy: boolean
  confirm: boolean
}

function freshState(hostId: ExecutionHostId): TakeoverUiState {
  return { hostId, takeover: null, error: null, busy: false, confirm: false }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isTakeoverStatus(value: unknown): value is MemoryProviderGlobalTakeoverStatus {
  return (
    typeof value === 'object' &&
    value !== null &&
    'active' in value &&
    typeof value.active === 'boolean' &&
    'bots' in value &&
    Array.isArray(value.bots)
  )
}

export type MemoryGlobalTakeoverState = TakeoverUiState & {
  loading: boolean
  setConfirm: (checked: boolean) => void
  refresh: () => Promise<void>
  toggle: (enabled: boolean) => Promise<void>
}

export function useMemoryGlobalTakeover(
  target: RuntimeClientTarget,
  hostId: ExecutionHostId
): MemoryGlobalTakeoverState {
  const [stored, setStored] = useState<TakeoverUiState>(() => freshState(hostId))
  const loadSeq = useRef(0)
  const toggleSeq = useRef(0)
  const current = stored.hostId === hostId ? stored : freshState(hostId)

  const update = useCallback(
    (host: ExecutionHostId, edit: (state: TakeoverUiState) => TakeoverUiState): void => {
      setStored((previous) => edit(previous.hostId === host ? previous : freshState(host)))
    },
    []
  )

  const refresh = useCallback(async (): Promise<void> => {
    const host = hostId
    const requestId = ++loadSeq.current
    let next: MemoryProviderGlobalTakeoverStatus | null = null
    let failure: string | null = null
    try {
      next = await getMemoryGlobalTakeover(target)
    } catch (error) {
      failure = messageOf(error)
    }
    if (requestId !== loadSeq.current) {
      return
    }
    if (failure !== null || !isTakeoverStatus(next)) {
      update(host, (state) => ({
        ...state,
        error:
          failure ??
          translate('settings.memory.invalidTakeoverStatus', 'Invalid global takeover status.')
      }))
      return
    }
    update(host, (state) => ({ ...state, takeover: next, error: null }))
  }, [hostId, target, update])

  useEffect(() => {
    void refresh()
    const unsubscribe = onMemoryProvidersChanged(() => {
      void refresh()
    }, hostId)
    return () => {
      unsubscribe()
      loadSeq.current += 1
      toggleSeq.current += 1
    }
  }, [hostId, refresh])

  const setConfirm = useCallback(
    (checked: boolean): void => {
      update(hostId, (state) => ({ ...state, confirm: checked }))
    },
    [hostId, update]
  )

  const toggle = useCallback(
    async (enabled: boolean): Promise<void> => {
      const host = hostId
      if (!current.confirm || current.busy) {
        return
      }
      const requestId = ++toggleSeq.current
      update(host, (state) => ({ ...state, busy: true, error: null }))
      let next: MemoryProviderGlobalTakeoverStatus | null = null
      let failure: string | null = null
      try {
        next = await setMemoryGlobalTakeover(target, { enabled })
      } catch (error) {
        failure = messageOf(error)
      }
      if (requestId !== toggleSeq.current) {
        return
      }
      if (failure !== null || !isTakeoverStatus(next)) {
        update(host, (state) => ({
          ...state,
          busy: false,
          error:
            failure ??
            translate('settings.memory.invalidTakeoverStatus', 'Invalid global takeover status.')
        }))
        return
      }
      update(host, (state) => ({
        ...state,
        takeover: next,
        busy: false,
        confirm: false,
        error: null
      }))
    },
    [current.busy, current.confirm, hostId, target, update]
  )

  return {
    ...current,
    loading: current.takeover === null && current.error === null,
    setConfirm,
    refresh,
    toggle
  }
}
