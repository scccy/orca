import type { Bot } from '../../shared/bot-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { Project } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { PluginService } from '../plugins/plugin-service'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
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
  getExistingOrchestrationDb: () => OrchestrationDbConnection | null
  getTerminalProcessIncarnation?: (terminalHandle: string) => string | null
}

export function createRuntimeMemoryProviderService(deps: {
  userDataPath: string
  host: RuntimeMemoryProviderHost
  botsRoot: () => string
  defaultActorId: () => string | null
}): MemoryProviderService {
  const { host } = deps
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
