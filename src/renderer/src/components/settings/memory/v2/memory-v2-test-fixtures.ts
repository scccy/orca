import type { Bot } from '../../../../../../shared/bot-types'
import type {
  PublicMemoryProviderInfo,
  SharedKnowledgeProjectKbInfo
} from '../../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

export type V2FakeCall = { method: string; params: Record<string, unknown> }

export function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-alpha',
    name: 'Alpha',
    hostId: 'local',
    folder: 'alpha',
    folderWorkspaceId: 'folder-alpha',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides
  }
}

export function makeProvider(
  overrides: Partial<PublicMemoryProviderInfo> = {}
): PublicMemoryProviderInfo {
  return {
    descriptor: {
      id: 'acme-mem',
      pluginId: 'acme.memory',
      name: 'Acme Memory',
      version: '2.1.0',
      summary: 'Schema-driven external memory backend',
      capabilities: {
        autoInject: true,
        autoRetain: true,
        sharedKnowledgeBase: true,
        autoProvisionBotKey: true,
        nativeMemoryMigration: true
      },
      adminConfigSchema: [
        { key: 'endpoint', label: 'Service URL', type: 'url', required: true },
        { key: 'root_key', label: 'Root Key', type: 'string', secret: true, required: true }
      ],
      botConfigSchema: [
        { key: 'bank_id', label: 'Bank', type: 'string', uniquePerBot: true },
        { key: 'bot_key', label: 'Bot Key', type: 'string', secret: true }
      ]
    },
    enabled: true,
    adminConfig: { endpoint: 'https://memory.example.test' },
    adminSecretConfigured: { root_key: true },
    botSecretConfigured: { bot_key: false },
    workerState: 'running',
    pluginKey: 'acme.memory',
    recallTimeoutMs: 5000,
    retainTimeoutMs: 15000,
    ...overrides
  }
}

export function makeKb(
  overrides: Partial<SharedKnowledgeProjectKbInfo> = {}
): SharedKnowledgeProjectKbInfo {
  return {
    projectKey: 'proj-one',
    kbId: 'kb:proj:proj-one',
    name: 'Project One',
    linkedBotIds: [],
    ...overrides
  }
}
