import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MemoryProviderPrBotProject } from '../../../../../../shared/memory-providers'
import type { SharedKnowledgeProjectKbInfo } from '../../../../../../shared/memory-providers'
import type { PublicMemoryProviderInfo } from '../../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useHostBots } from '@/lib/bot-catalog'
import {
  getMemoryProviderDelegation,
  listMemoryProjectKbs,
  listMemoryProviders,
  listMemoryPrBots,
  onMemoryProvidersChanged
} from '@/runtime/memory-providers/memory-providers-client'
import { useMemoryProviders } from '@/runtime/memory-providers/use-memory-providers'
import { activeProviderId, mergeProjectKbLinks } from './memory-v2-helpers'
import { useMemoryGlobalTakeover } from '../memory-takeover-state'

export type MemoryV2Data = {
  target: RuntimeClientTarget
  hostId: ReturnType<typeof getRuntimeTargetHostId>
  providers: PublicMemoryProviderInfo[]
  providersLoading: boolean
  providersError: string | null
  refreshProviders: () => Promise<void>
  bots: ReturnType<typeof useHostBots>
  provider: PublicMemoryProviderInfo | undefined
  enabledProviders: PublicMemoryProviderInfo[]
  kbProviders: PublicMemoryProviderInfo[]
  selectedProviderId: string | null
  setSelectedProviderId: (id: string | null) => void
  takeoverState: ReturnType<typeof useMemoryGlobalTakeover>
  delegation: { delegateBotId: string | null } | null
  botSecrets: Record<string, Record<string, boolean>>
  prBots: MemoryProviderPrBotProject[]
  prBotsLoading: boolean
  prBotsError: string | null
  projectKbs: SharedKnowledgeProjectKbInfo[]
  projectKbsSupported: boolean
  projectKbsLoading: boolean
  projectKbsError: string | null
  refreshProjects: () => Promise<void>
  refreshPrBots: () => Promise<void>
  refreshAll: () => Promise<void>
}

export function useMemoryV2Data(target: RuntimeClientTarget): MemoryV2Data {
  const hostId = getRuntimeTargetHostId(target)
  const {
    providers,
    loading: providersLoading,
    error: providersError,
    refresh: refreshProviders
  } = useMemoryProviders(target)
  const bots = useHostBots(hostId)
  const takeoverState = useMemoryGlobalTakeover(target, hostId)
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null)
  const providerId = activeProviderId(providers, selectedProviderId)
  const provider = useMemo(
    () => providers.find((entry) => entry.descriptor.id === providerId),
    [providerId, providers]
  )
  const enabledProviders = useMemo(() => providers.filter((entry) => entry.enabled), [providers])
  const kbProviders = useMemo(
    () =>
      providers.filter(
        (entry) => entry.enabled && entry.descriptor.capabilities.sharedKnowledgeBase
      ),
    [providers]
  )

  const [botSecrets, setBotSecrets] = useState<Record<string, Record<string, boolean>>>({})
  const [prBots, setPrBots] = useState<MemoryProviderPrBotProject[]>([])
  const [prBotsLoading, setPrBotsLoading] = useState(false)
  const [prBotsError, setPrBotsError] = useState<string | null>(null)
  const [projectKbs, setProjectKbs] = useState<SharedKnowledgeProjectKbInfo[]>([])
  const [projectKbsSupported, setProjectKbsSupported] = useState(true)
  const [projectKbsLoading, setProjectKbsLoading] = useState(false)
  const [projectKbsError, setProjectKbsError] = useState<string | null>(null)
  const [delegation, setDelegation] = useState<{ delegateBotId: string | null } | null>(null)
  const requestSeq = useRef(0)
  const prBotsSeq = useRef(0)
  const secretsSeq = useRef(0)

  const refreshProjects = useCallback(async (): Promise<void> => {
    const requestId = ++requestSeq.current
    if (!providerId) {
      setProjectKbs([])
      setProjectKbsSupported(true)
      setProjectKbsError(null)
      setProjectKbsLoading(false)
      return
    }
    const currentProvider = providers.find((entry) => entry.descriptor.id === providerId)
    if (!currentProvider || !currentProvider.descriptor.capabilities.sharedKnowledgeBase) {
      setProjectKbs([])
      setProjectKbsSupported(false)
      setProjectKbsError(null)
      setProjectKbsLoading(false)
      return
    }
    setProjectKbsLoading(true)
    try {
      const base = await listMemoryProjectKbs(target, { providerId })
      if (requestId !== requestSeq.current) {
        return
      }
      if (!base.supported) {
        setProjectKbs([])
        setProjectKbsSupported(false)
        setProjectKbsError(null)
        return
      }
      const perBot = await Promise.all(
        bots.map(async (bot) => {
          try {
            const result = await listMemoryProjectKbs(target, { providerId, botId: bot.id })
            return result.supported
              ? { botId: bot.id, kbs: result.kbs }
              : { botId: bot.id, kbs: [] }
          } catch {
            return { botId: bot.id, kbs: [] }
          }
        })
      )
      if (requestId !== requestSeq.current) {
        return
      }
      setProjectKbs(mergeProjectKbLinks(base.kbs, perBot))
      setProjectKbsSupported(true)
      setProjectKbsError(null)
    } catch (err) {
      if (requestId !== requestSeq.current) {
        return
      }
      setProjectKbsError(err instanceof Error ? err.message : String(err))
    } finally {
      if (requestId === requestSeq.current) {
        setProjectKbsLoading(false)
      }
    }
  }, [bots, providerId, providers, target])

  const refreshDelegation = useCallback(async (): Promise<void> => {
    try {
      const result = await getMemoryProviderDelegation(target)
      setDelegation({ delegateBotId: result.delegateBotId ?? null })
    } catch {
      setDelegation(null)
    }
  }, [target])

  const refreshPrBots = useCallback(async (): Promise<void> => {
    const requestId = ++prBotsSeq.current
    setPrBotsLoading(true)
    try {
      const result = await listMemoryPrBots(target)
      if (requestId !== prBotsSeq.current) {
        return
      }
      setPrBots(result.projects)
      setPrBotsError(null)
    } catch (err) {
      if (requestId !== prBotsSeq.current) {
        return
      }
      setPrBotsError(err instanceof Error ? err.message : String(err))
    } finally {
      if (requestId === prBotsSeq.current) {
        setPrBotsLoading(false)
      }
    }
  }, [target])

  // Per-bot readback of which secret fields are stored in Keychain (booleans only).
  const loadBotSecrets = useCallback(async (): Promise<void> => {
    const requestId = ++secretsSeq.current
    const entries = await Promise.all(
      bots.map(async (bot) => {
        try {
          const list = await listMemoryProviders(target, bot.id)
          const entry = list.find(
            (candidate) =>
              candidate.descriptor.id === (bot.externalMemory?.providerId ?? providerId)
          )
          return [bot.id, entry?.botSecretConfigured ?? {}] as const
        } catch {
          return [bot.id, {}] as const
        }
      })
    )
    if (requestId !== secretsSeq.current) {
      return
    }
    const next: Record<string, Record<string, boolean>> = {}
    for (const [botId, configured] of entries) {
      next[botId] = configured
    }
    setBotSecrets(next)
  }, [bots, providerId, target])

  useEffect(() => {
    void refreshProjects()
  }, [refreshProjects])

  useEffect(() => {
    void refreshPrBots()
  }, [refreshPrBots])

  useEffect(() => {
    void refreshDelegation()
  }, [refreshDelegation])

  useEffect(() => {
    void loadBotSecrets()
  }, [loadBotSecrets])

  const refreshTakeover = takeoverState.refresh
  const refreshAll = useCallback(async (): Promise<void> => {
    await Promise.all([
      refreshProviders(),
      refreshTakeover(),
      refreshProjects(),
      refreshPrBots(),
      refreshDelegation(),
      loadBotSecrets()
    ])
  }, [
    loadBotSecrets,
    refreshDelegation,
    refreshPrBots,
    refreshProjects,
    refreshProviders,
    refreshTakeover
  ])

  useEffect(() => {
    return onMemoryProvidersChanged(() => {
      void refreshAll()
    }, hostId)
  }, [hostId, refreshAll])

  return {
    target,
    hostId,
    providers,
    providersLoading,
    providersError,
    refreshProviders,
    bots,
    provider,
    enabledProviders,
    kbProviders,
    selectedProviderId: providerId,
    setSelectedProviderId,
    takeoverState,
    delegation,
    botSecrets,
    prBots,
    prBotsLoading,
    prBotsError,
    projectKbs,
    projectKbsSupported,
    projectKbsLoading,
    projectKbsError,
    refreshProjects,
    refreshPrBots,
    refreshAll
  }
}
