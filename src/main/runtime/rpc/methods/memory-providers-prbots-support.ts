import type { Bot } from '../../../../shared/bot-types'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { redactMemoryProviderSecrets } from '../../../../shared/memory-providers/memory-provider-diagnostics'
import type {
  MemoryProviderResolvedAuth,
  SharedKnowledgeApi
} from '../../../../shared/memory-providers/memory-provider-interface'
import type { SharedKnowledgeDocument } from '../../../../shared/memory-providers/memory-provider-schemas'
import { InvalidArgumentError } from '../core'

export const DEGRADED_PROVIDER_DISABLED = 'provider_disabled'
export const DEGRADED_DOCS_UNSUPPORTED = 'provider_missing_shared_knowledge_docs'
export const DEGRADED_KB_DELETE_UNSUPPORTED = 'provider_missing_shared_knowledge_delete_kb'
export const DEGRADED_SHARED_KNOWLEDGE_UNSUPPORTED = 'provider_missing_shared_knowledge'

export {
  resolveKnowledgeAccess,
  resolveSharedKnowledge,
  trustedBotSessionId
} from './memory-providers-prbots-access'
export type { KnowledgeAccess, SharedKnowledgeTarget } from './memory-providers-prbots-access'

export function supportsDocuments(
  api: SharedKnowledgeApi | undefined
): api is SharedKnowledgeApi & {
  listDocuments: NonNullable<SharedKnowledgeApi['listDocuments']>
  getDocument: NonNullable<SharedKnowledgeApi['getDocument']>
  createDocument: NonNullable<SharedKnowledgeApi['createDocument']>
  updateDocument: NonNullable<SharedKnowledgeApi['updateDocument']>
  deleteDocument: NonNullable<SharedKnowledgeApi['deleteDocument']>
} {
  return Boolean(
    api?.listDocuments &&
    api.getDocument &&
    api.createDocument &&
    api.updateDocument &&
    api.deleteDocument
  )
}

function safeErrorMessage(error: unknown, auth: MemoryProviderResolvedAuth): string {
  const message = error instanceof Error ? error.message : String(error)
  return redactMemoryProviderSecrets(message, {
    secretValues: [
      ...Object.values(auth.adminSecrets ?? {}),
      ...Object.values(auth.botSecrets ?? {})
    ]
  })
}

export async function callProvider<T>(
  label: string,
  timeoutMs: number,
  auth: MemoryProviderResolvedAuth,
  run: () => Promise<T>
): Promise<T> {
  const outcome = await withTimeout(
    run().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error })
    ),
    timeoutMs,
    {
      ok: false as const,
      error: new Error(`Memory provider ${label} timed out`)
    }
  )
  if (!outcome.ok) {
    throw new Error(safeErrorMessage(outcome.error, auth))
  }
  return outcome.value
}

export function authFields(
  auth: MemoryProviderResolvedAuth,
  bot: Bot | undefined
): {
  adminConfig?: MemoryProviderResolvedAuth['adminConfig']
  adminSecrets?: Record<string, string>
  botConfig?: MemoryProviderResolvedAuth['botConfig']
} {
  return {
    ...(auth.adminConfig ? { adminConfig: auth.adminConfig } : {}),
    ...(auth.adminSecrets ? { adminSecrets: auth.adminSecrets } : {}),
    ...(bot?.externalMemory?.botConfig ? { botConfig: bot.externalMemory.botConfig } : {})
  }
}

export type ProjectKbTarget = {
  access: { projectKey: string; bot?: Bot }
  api: SharedKnowledgeApi | undefined
  auth: MemoryProviderResolvedAuth
  timeoutMs: number
}

export async function assertProjectKb(target: ProjectKbTarget, kbId?: string): Promise<void> {
  if (!kbId) {
    return
  }
  const api = target.api
  if (!api?.listLinkedKBs) {
    throw new InvalidArgumentError('Memory provider does not support project knowledge bases')
  }
  const kbs = await callProvider('listLinkedKBs', target.timeoutMs, target.auth, () =>
    api.listLinkedKBs!({
      projectKey: target.access.projectKey,
      ...authFields(target.auth, target.access.bot)
    })
  )
  if (!kbs.some((kb) => kb.projectKey === target.access.projectKey && kb.kbId === kbId)) {
    throw new InvalidArgumentError(
      `Knowledge base "${kbId}" does not belong to project "${target.access.projectKey}"`
    )
  }
}

export async function requireProjectDocument(
  target: ProjectKbTarget,
  params: { documentId: string; kbId?: string }
): Promise<SharedKnowledgeDocument> {
  const api = target.api
  if (!api?.getDocument) {
    throw new InvalidArgumentError('Memory provider does not support project documents')
  }
  const existing = await callProvider('getDocument', target.timeoutMs, target.auth, () =>
    api.getDocument!({
      projectKey: target.access.projectKey,
      ...(params.kbId ? { kbId: params.kbId } : {}),
      documentId: params.documentId,
      ...authFields(target.auth, target.access.bot)
    })
  )
  if (
    !existing ||
    existing.documentId !== params.documentId ||
    existing.projectKey !== target.access.projectKey ||
    (params.kbId !== undefined && existing.kbId !== params.kbId)
  ) {
    throw new InvalidArgumentError(
      `Project document "${params.documentId}" does not belong to project "${target.access.projectKey}"`
    )
  }
  return existing
}

export async function ensureProjectKb(
  target: ProjectKbTarget,
  projectName?: string
): Promise<{ kbId: string; created: boolean }> {
  const api = target.api
  if (!api?.ensureProjectKB) {
    throw new InvalidArgumentError('Memory provider does not support project knowledge bases')
  }
  const { adminConfig, adminSecrets } = authFields(target.auth, target.access.bot)
  const result = await callProvider('ensureProjectKB', target.timeoutMs, target.auth, () =>
    api.ensureProjectKB({
      projectKey: target.access.projectKey,
      ...(projectName ? { projectName } : {}),
      ...(adminConfig ? { adminConfig } : {}),
      ...(adminSecrets ? { adminSecrets } : {})
    })
  )
  if (!result.kbId) {
    throw new InvalidArgumentError('Memory provider did not return a project knowledge base id')
  }
  await assertProjectKb(target, result.kbId)
  return { kbId: result.kbId, created: result.created === true }
}
