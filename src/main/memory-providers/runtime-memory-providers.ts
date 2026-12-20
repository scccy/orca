import type { Bot } from '../../shared/bot-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { Project } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import {
  findLinksForSession,
  type ExternalConversationLinkStore
} from '../external-conversations/external-conversation-links'
import type { PluginService } from '../plugins/plugin-service'
import type { ScopeResolverOrchestrationDb } from './memory-scope-resolution'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { getPluginServiceForRpc } from '../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { MemoryProviderService } from './memory-provider-service'
import type { MemoryProviderPluginHost } from './memory-provider-registry'
import type { WorktreeGitInfo } from './scope-project-identity'

export function adaptPluginServiceForMemoryProviders(
  pluginService: PluginService | null
): MemoryProviderPluginHost | null {
  if (!pluginService) {
    return null
  }
  return {
    getDiscovered: () => pluginService.getDiscovered(),
    isApprovedPlugin: (plugin) => pluginService.isApprovedPlugin(plugin),
    ensureWorker: (plugin) => pluginService.eventDelivery.ensureWorker(plugin),
    workerState: (pluginKey) => pluginService.workerState(pluginKey),
    onChanged: (listener) => pluginService.onChanged(listener)
  }
}

export type RuntimeMemoryProviderHost = {
  bots: { list: () => readonly Bot[] }
  getStore: () => {
    getRepo: (
      repoId: string
    ) => (Pick<Repo, 'id' | 'displayName' | 'path'> & { kind?: Repo['kind'] }) | undefined
    getProjects?: () => readonly Pick<Project, 'id' | 'displayName' | 'members' | 'sourceRepoIds'>[]
    getWorktreeMeta: (workspaceId: string) => Pick<WorktreeMeta, 'botOwner'> | undefined
    getFolderWorkspace?: (
      workspaceId: string
    ) => Pick<FolderWorkspace, 'id' | 'botOwner' | 'folderPath'> | undefined
  } | null
  getWorktreeGitInfo?: (workspaceId: string) => WorktreeGitInfo | null | undefined
  getExistingOrchestrationDb: () => ScopeResolverOrchestrationDb | null
  getTerminalProcessIncarnation?: (terminalHandle: string) => string | null
}

type RuntimeStore = NonNullable<ReturnType<RuntimeMemoryProviderHost['getStore']>>

function isConversationLinkStore(
  store: RuntimeStore
): store is RuntimeStore & ExternalConversationLinkStore {
  return 'getAllWorktreeMeta' in store
}

export function createRuntimeMemoryProviderService(deps: {
  userDataPath: string
  host: RuntimeMemoryProviderHost
  botsRoot: () => string
  defaultActorId: () => string | null
}): MemoryProviderService {
  const { host } = deps
  const getConversationLinks = (sessionId: string): readonly ExternalConversationLink[] => {
    const store = host.getStore()
    if (!store || !isConversationLinkStore(store)) {
      throw new Error('Conversation link store is unavailable while resolving memory chat scope.')
    }
    return findLinksForSession(store, sessionId).map(({ link }) => link)
  }
  const service = new MemoryProviderService({
    userDataPath: deps.userDataPath,
    bots: () => host.bots.list(),
    botsRoot: deps.botsRoot,
    getRepo: (repoId) => host.getStore()?.getRepo(repoId),
    getProjects: () => host.getStore()?.getProjects?.() ?? [],
    getWorktreeMeta: (workspaceId) => host.getStore()?.getWorktreeMeta(workspaceId),
    getFolderWorkspace: (workspaceId) => host.getStore()?.getFolderWorkspace?.(workspaceId),
    getSessionRecord: (sessionId) => readAgentSessionRecordStore()?.getRecord(sessionId) ?? null,
    getOrchestrationDb: () => host.getExistingOrchestrationDb(),
    getConversationLinks,
    getTerminalProcessIncarnation: (terminalHandle) =>
      host.getTerminalProcessIncarnation?.(terminalHandle) ?? null,
    ...(host.getWorktreeGitInfo
      ? { getWorktreeGitInfo: (workspaceId: string) => host.getWorktreeGitInfo?.(workspaceId) }
      : {}),
    defaultActorId: deps.defaultActorId
  })
  const pluginService = getPluginServiceForRpc()
  if (pluginService) {
    service.bindPluginService(adaptPluginServiceForMemoryProviders(pluginService))
  }
  return service
}
