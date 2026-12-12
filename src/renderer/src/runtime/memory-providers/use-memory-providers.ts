import { useCallback, useEffect, useState } from 'react'
import type { PublicMemoryProviderInfo } from '../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getRuntimeTargetHostId } from '../rpc/targets/runtime-client-target'
import { listMemoryProviders, onMemoryProvidersChanged } from './memory-providers-client'

export type MemoryProvidersLoadState = {
  providers: PublicMemoryProviderInfo[]
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
}

export function useMemoryProviders(
  target: RuntimeClientTarget,
  botId?: string
): MemoryProvidersLoadState {
  const hostId = getRuntimeTargetHostId(target)
  const [providers, setProviders] = useState<PublicMemoryProviderInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const list = await listMemoryProviders(target, botId)
      setProviders(list)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [botId, target])

  useEffect(() => {
    let canceled = false
    const load = async (): Promise<void> => {
      try {
        const list = await listMemoryProviders(target, botId)
        if (!canceled) {
          setProviders(list)
          setError(null)
        }
      } catch (err) {
        if (!canceled) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (!canceled) {
          setLoading(false)
        }
      }
    }
    void load()
    const unsubscribe = onMemoryProvidersChanged(() => {
      void load()
    }, hostId)
    return () => {
      canceled = true
      unsubscribe()
    }
  }, [botId, hostId, target])

  return { providers, loading, error, refresh }
}
