import { rm } from 'node:fs/promises'
import {
  SharedKnowledgeDocumentSchema,
  type SharedKnowledgeDocument
} from '../../../../shared/memory-providers/memory-provider-schemas'
import type { Bot } from '../../../../shared/bot-types'
import { setSecretStore } from '../../../../shared/secure-storage/secret-store'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { RpcCallerIdentity } from '../callers/rpc-caller-identity'
import { LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'

export const CHAT_A = testOrcaSessionId('00000000-0000-4000-8000-0000000000a1')
export const CHAT_B = testOrcaSessionId('00000000-0000-4000-8000-0000000000b1')
export const CHAT_C = testOrcaSessionId('00000000-0000-4000-8000-0000000000c0')
export const CHAT_NORMAL = testOrcaSessionId('00000000-0000-4000-8000-0000000000c1')
export const WORKER_A = testOrcaSessionId('00000000-0000-4000-8000-0000000000d1')

export const tempDirs: string[] = []
let resetStore: (() => void) | null = null

export function resetPrBotTestStore(): void {
  resetStore = installFakeEncryptedSecretStore()
}

export async function cleanupPrBotTestResources(): Promise<void> {
  resetStore?.()
  resetStore = null
  await Promise.all(tempDirs.splice(0).map((entry) => rm(entry, { recursive: true, force: true })))
}

export function trackPrBotTestSecretStore(): void {
  resetStore = installFakeEncryptedSecretStore()
}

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

export function makeBot(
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

export type FakeKb = {
  projectKey: string
  kbId: string
  name: string
  linked: Map<string, 'ro' | 'rw'>
  documents: Map<string, SharedKnowledgeDocument>
}

export type KnowledgeProviderOptions = {
  id?: string
  sharedKnowledgeBase?: boolean
  sharedKnowledgeDocs?: boolean
  includeSharedKnowledge?: boolean
  includeDeleteKb?: boolean
  uniquePerBotFieldKey?: string
}

export const PRBOT_CALLER: RpcCallerIdentity = LOCAL_CLI_RPC_CALLER

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function documentFromRpc(response: unknown): SharedKnowledgeDocument {
  if (!isRecord(response) || !isRecord(response.result)) {
    throw new Error('Expected an RPC result with a project document')
  }
  return SharedKnowledgeDocumentSchema.parse(response.result.document)
}

export function listProjectsFromRpc(response: unknown): Record<string, unknown>[] {
  if (
    !isRecord(response) ||
    !isRecord(response.result) ||
    !Array.isArray(response.result.projects)
  ) {
    return []
  }
  return response.result.projects.filter(isRecord)
}

export function listKbsFromRpc(response: unknown): Record<string, unknown>[] {
  if (!isRecord(response) || !isRecord(response.result) || !Array.isArray(response.result.kbs)) {
    return []
  }
  return response.result.kbs.filter(isRecord)
}
