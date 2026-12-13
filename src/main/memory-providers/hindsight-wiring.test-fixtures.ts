import {
  pluginEvent,
  pluginOutcomeResponse,
  pluginRequest,
  type PluginEnvelope
} from '../../shared/plugins/frames/plugin-protocol'
import {
  WORKER_EVENTS,
  WORKER_METHODS,
  readPluginWorkerEvent
} from '../../shared/plugins/workers/plugin-host-protocol'
import type { Bot } from '../../shared/bot-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { BotToolRelay } from '../bots/tool-relay/bot-tool-relay'
import { PluginService } from '../plugins/plugin-service'
import { createPluginWorkerRuntime } from '../plugins/workers/child-runtime/plugin-host-runtime'
import type { PluginWorkerHandle } from '../plugins/workers/parent-process/plugin-host-process-types'
import type { PluginWorkerFactory } from '../plugins/workers/worker-supervision/plugin-worker-startup'
import { MemoryProviderService } from './memory-provider-service'
import { adaptPluginServiceForMemoryProviders } from './runtime-memory-providers'

export function installFakeEncryptedSecretStore(): () => void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (plain) =>
      Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher) =>
      Buffer.from(cipher.toString('utf8').slice(4), 'base64').toString('utf8')
  })
  return () => {
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => 'unavailable',
      encryptString: () => {
        throw new Error('unavailable')
      },
      decryptString: () => {
        throw new Error('unavailable')
      }
    })
  }
}

export function makeWiringBot(
  overrides: Partial<Bot> & { id: string; name: string; folder: string; folderWorkspaceId: string }
): Bot {
  return {
    hostId: 'local',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides
  }
}

export function createInProcessPluginWorkerFactory(): PluginWorkerFactory {
  return async (options) => {
    let nextId = 1
    let disposed = false
    let commands: string[] = []
    const exitCallbacks: ((code: number | null) => void)[] = []
    const pending = new Map<
      number,
      { resolve: (value: unknown) => void; reject: (error: Error) => void }
    >()
    let resolveReady: ((cmds: string[]) => void) | null = null
    let rejectReady: ((err: Error) => void) | null = null

    const readyPromise = new Promise<string[]>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })

    const runtime = createPluginWorkerRuntime({
      send: (message: PluginEnvelope) => {
        if (message.kind === 'req') {
          const { id, method, params } = message
          void options
            .executeHostCall(method, params)
            .then((outcome) => runtime.handleMessage(pluginOutcomeResponse(id, outcome)))
          return
        }
        if (message.kind === 'res') {
          const entry = pending.get(Number(message.id))
          if (!entry) {
            return
          }
          pending.delete(Number(message.id))
          if (message.error) {
            entry.reject(new Error(message.error.message || 'plugin worker error'))
            return
          }
          entry.resolve(message.result)
          return
        }
        if (message.kind === 'evt') {
          const event = readPluginWorkerEvent(message)
          if (event?.event === WORKER_EVENTS.ready) {
            commands = event.payload.commands
            resolveReady?.(commands)
          } else if (event?.event === WORKER_EVENTS.fatal) {
            rejectReady?.(new Error(event.payload.error))
          } else if (event?.event === WORKER_EVENTS.log) {
            options.log(event.payload.level, event.payload.message)
          }
        }
      },
      exit: (code) => {
        for (const cb of exitCallbacks) {
          cb(code)
        }
      }
    })

    await runtime.handleMessage(
      pluginEvent(WORKER_EVENTS.init, {
        pluginId: options.pluginId,
        pluginRoot: options.rootDir,
        mainEntry: options.mainEntry,
        grantedCapabilities: [...options.grantedCapabilities],
        ...(options.allowProposed ? { allowProposed: true } : {})
      })
    )
    await readyPromise

    const callWorker = (method: string, payload: unknown): Promise<unknown> => {
      if (disposed) {
        return Promise.reject(new Error('worker disposed'))
      }
      const id = nextId++
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        void runtime.handleMessage(pluginRequest(id, method, payload)).catch((err: unknown) => {
          if (pending.delete(id)) {
            reject(err instanceof Error ? err : new Error(String(err)))
          }
        })
      })
    }

    const handle: PluginWorkerHandle = {
      commands,
      invokeCommand: (commandId, args) =>
        callWorker(WORKER_METHODS.invokeCommand, { commandId, args }),
      requestFromPanel: ({ name, input, panel }) =>
        callWorker(WORKER_METHODS.panelRequest, { name, input, panel }),
      runHook: (event, payload) => callWorker(WORKER_METHODS.runHook, { event, payload }),
      callMemoryProvider: (providerId, method, payload) =>
        callWorker(WORKER_METHODS.callMemoryProvider, { providerId, method, payload }),
      notifyDataChanged: (change) => {
        void runtime.handleMessage(pluginEvent(WORKER_EVENTS.dataChanged, change))
      },
      deliverEvent: () => {},
      lastActivityAt: () => Date.now(),
      inFlightCount: () => pending.size,
      dispose: async () => {
        if (disposed) {
          return
        }
        disposed = true
        await runtime.shutdown()
      },
      kill: () => {
        disposed = true
      },
      onExit: (cb) => {
        exitCallbacks.push(cb)
      }
    }
    return handle
  }
}

export async function createHindsightPluginService(options: {
  userDataPath: string
  pluginDir: string
}): Promise<{ pluginService: PluginService; pluginKey: string }> {
  let consents: Record<string, string> = {}
  const pluginService = new PluginService({
    userDataPath: options.userDataPath,
    hostVersion: '1.4.307',
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => [],
    getPluginConsents: () => consents,
    getDevPluginPaths: () => [options.pluginDir],
    workerFactory: createInProcessPluginWorkerFactory()
  })
  await pluginService.initialize()
  const discovered = pluginService
    .getDiscovered()
    .find((entry) => !('error' in entry) && entry.rootDir === options.pluginDir)
  if (!discovered || 'error' in discovered) {
    throw new Error(
      `Failed to discover orca-memory-hindsight plugin: ${JSON.stringify(pluginService.getDiscovered())}`
    )
  }
  consents = { [discovered.pluginKey]: discovered.consentFingerprint }
  await pluginService.reconcileActivationState()
  return { pluginService, pluginKey: discovered.pluginKey }
}

export function createWiringMemoryService(options: {
  userDataPath: string
  botsRoot: string
  repoDir: string
  projectId: string
  bots: () => Bot[]
  pluginService: PluginService
  relayUpstream?: (url: string, init?: RequestInit) => Promise<Response>
}): { service: MemoryProviderService; relay: BotToolRelay } {
  const relay = new BotToolRelay(
    options.relayUpstream ??
      (async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
  )
  const service = new MemoryProviderService({
    userDataPath: options.userDataPath,
    botsRoot: () => options.botsRoot,
    bots: options.bots,
    relay,
    getProjects: () => [
      {
        id: options.projectId,
        displayName: 'Shared Orca Project',
        members: [
          {
            id: 'member-shared',
            kind: 'git',
            repoId: 'repo-shared',
            sourcePath: options.repoDir,
            displayName: 'Repo Shared'
          }
        ],
        sourceRepoIds: ['repo-shared']
      }
    ],
    getRepo: (repoId) =>
      repoId === 'repo-shared'
        ? { id: 'repo-shared', displayName: 'Repo Shared', path: options.repoDir }
        : undefined,
    resolveGitCommonDir: async (dir) => `${dir}/.git`,
    resolveRealPath: async (dir) => dir
  })
  service.bindPluginService(adaptPluginServiceForMemoryProviders(options.pluginService))
  return { service, relay }
}
