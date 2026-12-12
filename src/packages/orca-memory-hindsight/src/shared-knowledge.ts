import type { HindsightHttpClient } from './hindsight-client.js'
import { HindsightUnsupportedCapabilityError } from './hindsight-types.js'
import type {
  MemoryProviderConfigRecord,
  ProjectDocSource,
  SharedKnowledgeApi,
  SharedKnowledgeEnsureProjectKBInput,
  SharedKnowledgeIngestProjectDocsInput,
  SharedKnowledgeLinkBotInput,
  SharedKnowledgeListLinkedKBsInput,
  SharedKnowledgeProjectKbInfo,
  SharedKnowledgeUnlinkBotInput
} from './memory-provider-spi.js'
import {
  contentSha256,
  diffKnowledgeDocs,
  discoverProjectDocSources
} from './project-doc-discovery.js'

export { contentSha256 }

export function projectKnowledgeBankId(projectKey: string): string {
  return `kb::proj::${projectKey}`
}

export function botMemoryBankId(botId: string): string {
  return `orca::bot::${botId}`
}

function projectKeyFromKbId(kbId: string): string {
  return kbId.startsWith('kb::proj::') ? kbId.slice('kb::proj::'.length) : kbId
}

function botIdFromBankId(bankId: string): string | null {
  return bankId.startsWith('orca::bot::') ? bankId.slice('orca::bot::'.length) : null
}

export type SharedKnowledgeAuth = {
  adminConfig?: MemoryProviderConfigRecord
  adminSecrets?: Record<string, string>
}

export class HindsightSharedKnowledge implements SharedKnowledgeApi {
  private readonly defaultClient: HindsightHttpClient
  private readonly resolveClient: (auth?: SharedKnowledgeAuth) => HindsightHttpClient
  private readonly knownHashes = new Map<string, string>()
  private readonly linkedBotsByKb = new Map<string, Set<string>>()
  private readonly knownKbMeta = new Map<
    string,
    { projectKey: string; name: string; docCount?: number; lastSyncedAt?: string }
  >()

  constructor(
    client: HindsightHttpClient,
    resolveClient?: (auth?: SharedKnowledgeAuth) => HindsightHttpClient
  ) {
    this.defaultClient = client
    this.resolveClient = resolveClient ?? (() => this.defaultClient)
  }

  private async assertKnowledgeBanksSupported(client: HindsightHttpClient): Promise<void> {
    const ver = client.cachedVersion ?? (await client.version())
    if (ver.features && ver.features.knowledge_banks === false) {
      throw new HindsightUnsupportedCapabilityError(
        'knowledge_banks',
        'Server advertised features.knowledge_banks=false'
      )
    }
  }

  async ensureProjectKB(
    input: SharedKnowledgeEnsureProjectKBInput
  ): Promise<{ kbId: string; created: boolean }> {
    const client = this.resolveClient(input)
    await this.assertKnowledgeBanksSupported(client)
    const kbId = projectKnowledgeBankId(input.projectKey)
    const name = input.projectName ?? input.projectKey
    const existing = await client.getKnowledgeBank(kbId)
    this.knownKbMeta.set(kbId, {
      ...this.knownKbMeta.get(kbId),
      projectKey: input.projectKey,
      name,
      ...(existing?.document_count !== undefined ? { docCount: existing.document_count } : {})
    })
    if (existing) {
      return { kbId, created: false }
    }
    await client.createKnowledgeBank(kbId)
    this.knownKbMeta.set(kbId, {
      ...this.knownKbMeta.get(kbId),
      projectKey: input.projectKey,
      name,
      docCount: 0
    })
    return { kbId, created: true }
  }

  async ingestDocSources(
    kbId: string,
    sources: readonly ProjectDocSource[],
    auth?: SharedKnowledgeAuth
  ): Promise<{
    kbId: string
    ingestedCount: number
    skippedCount: number
    ingestedDocumentIds: string[]
    skippedUnchangedDocumentIds: string[]
    operationIds: string[]
  }> {
    const client = this.resolveClient(auth)
    await this.assertKnowledgeBanksSupported(client)
    if (sources.length === 0) {
      return {
        kbId,
        ingestedCount: 0,
        skippedCount: 0,
        ingestedDocumentIds: [],
        skippedUnchangedDocumentIds: [],
        operationIds: []
      }
    }

    const remoteDocs = await client.listKnowledgeBankDocuments(kbId)
    const { skippedIds, toIngest, items } = diffKnowledgeDocs(
      kbId,
      sources,
      remoteDocs.documents ?? [],
      this.knownHashes
    )
    if (toIngest.length === 0) {
      return {
        kbId,
        ingestedCount: 0,
        skippedCount: skippedIds.length,
        ingestedDocumentIds: [],
        skippedUnchangedDocumentIds: skippedIds,
        operationIds: []
      }
    }

    const res = await client.ingestKnowledgeTexts(kbId, items, false)
    const serverUnchanged = new Set(res.unchanged_document_ids ?? [])
    const ingestedDocumentIds: string[] = []

    for (const { source, hash } of toIngest) {
      this.knownHashes.set(`${kbId}::${source.documentId}`, hash)
      if (serverUnchanged.has(source.documentId)) {
        skippedIds.push(source.documentId)
      } else {
        ingestedDocumentIds.push(source.documentId)
      }
    }

    const projectKey = projectKeyFromKbId(kbId)
    const prevMeta = this.knownKbMeta.get(kbId)
    this.knownKbMeta.set(kbId, {
      projectKey: prevMeta?.projectKey ?? projectKey,
      name: prevMeta?.name ?? projectKey,
      docCount: sources.length,
      lastSyncedAt: new Date().toISOString()
    })

    return {
      kbId,
      ingestedCount: ingestedDocumentIds.length,
      skippedCount: skippedIds.length,
      ingestedDocumentIds,
      skippedUnchangedDocumentIds: skippedIds,
      operationIds: res.operation_ids ?? []
    }
  }

  async ingestProjectDocs(
    input: SharedKnowledgeIngestProjectDocsInput
  ): Promise<{ ingestedCount: number; skippedCount: number }> {
    const kbId = input.kbId ?? projectKnowledgeBankId(input.projectKey)
    const sources = await discoverProjectDocSources(input.repoRoot, input.paths)
    const res = await this.ingestDocSources(kbId, sources, input)
    return {
      ingestedCount: res.ingestedCount,
      skippedCount: res.skippedCount
    }
  }

  private async readBotLinkedKbIds(client: HindsightHttpClient, botId: string): Promise<string[]> {
    const cfg = await client.getBankConfig(botMemoryBankId(botId))
    if (!cfg) {
      return []
    }
    const list = cfg.config.knowledge_banks ?? cfg.overrides.knowledge_banks
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
  }

  async linkBotToProjectKB(input: SharedKnowledgeLinkBotInput): Promise<{ ok: boolean }> {
    if (input.permission && input.permission !== 'ro') {
      throw new Error(
        `Hindsight linked knowledge banks only support "ro" permission, got "${String(input.permission)}"`
      )
    }
    const client = this.resolveClient(input)
    await this.assertKnowledgeBanksSupported(client)
    const kbId = input.kbId ?? projectKnowledgeBankId(input.projectKey)
    const bankId = botMemoryBankId(input.botId)
    await client.ensureMemoryBank(bankId, `Orca Bot ${input.botId}`)
    const current = await this.readBotLinkedKbIds(client, input.botId)
    const next = current.includes(kbId) ? current : [...current, kbId]
    if (next.length !== current.length) {
      await client.patchBankConfig(bankId, { knowledge_banks: next })
    }
    const bots = this.linkedBotsByKb.get(kbId) ?? new Set<string>()
    bots.add(input.botId)
    this.linkedBotsByKb.set(kbId, bots)
    if (!this.knownKbMeta.has(kbId)) {
      this.knownKbMeta.set(kbId, { projectKey: input.projectKey, name: input.projectKey })
    }
    return { ok: true }
  }

  async unlinkBotFromProjectKB(input: SharedKnowledgeUnlinkBotInput): Promise<{ ok: boolean }> {
    const client = this.resolveClient(input)
    const kbId = input.kbId ?? projectKnowledgeBankId(input.projectKey)
    const bankId = botMemoryBankId(input.botId)
    const current = await this.readBotLinkedKbIds(client, input.botId)
    const next = current.filter((id) => id !== kbId)
    if (next.length !== current.length) {
      await client.patchBankConfig(bankId, { knowledge_banks: next })
    }
    this.linkedBotsByKb.get(kbId)?.delete(input.botId)
    return { ok: true }
  }

  async listLinkedKBs(
    input: SharedKnowledgeListLinkedKBsInput = {}
  ): Promise<SharedKnowledgeProjectKbInfo[]> {
    const client = this.resolveClient(input)
    const kbsById = new Map<string, SharedKnowledgeProjectKbInfo>()

    const upsert = (kbId: string, patch: Partial<SharedKnowledgeProjectKbInfo>) => {
      const existing = kbsById.get(kbId)
      const localMeta = this.knownKbMeta.get(kbId)
      const projectKey =
        patch.projectKey ??
        existing?.projectKey ??
        localMeta?.projectKey ??
        projectKeyFromKbId(kbId)
      const docCount = patch.docCount ?? existing?.docCount ?? localMeta?.docCount
      const lastSyncedAt = patch.lastSyncedAt ?? existing?.lastSyncedAt ?? localMeta?.lastSyncedAt
      kbsById.set(kbId, {
        projectKey,
        kbId,
        name: patch.name ?? existing?.name ?? localMeta?.name ?? projectKey,
        linkedBotIds: [
          ...new Set([
            ...(existing?.linkedBotIds ?? []),
            ...(patch.linkedBotIds ?? []),
            ...(this.linkedBotsByKb.get(kbId) ?? [])
          ])
        ],
        ...(docCount !== undefined ? { docCount } : {}),
        ...(lastSyncedAt ? { lastSyncedAt } : {})
      })
    }

    for (const [kbId, meta] of this.knownKbMeta.entries()) {
      upsert(kbId, { projectKey: meta.projectKey, name: meta.name })
    }
    for (const remote of await client.listKnowledgeBanks().catch(() => [])) {
      upsert(
        remote.bank_id,
        remote.document_count !== undefined ? { docCount: remote.document_count } : {}
      )
    }
    for (const bank of await client.listBanks().catch(() => [])) {
      const botId = botIdFromBankId(bank.bank_id)
      if (!botId) {
        continue
      }
      for (const kbId of bank.knowledge_banks ?? []) {
        upsert(kbId, { linkedBotIds: [botId] })
      }
    }
    if (input.botId) {
      for (const kbId of await this.readBotLinkedKbIds(client, input.botId).catch(() => [])) {
        upsert(kbId, { linkedBotIds: [input.botId] })
      }
    }

    let results = [...kbsById.values()]
    if (input.projectKey) {
      results = results.filter((entry) => entry.projectKey === input.projectKey)
    }
    if (input.botId) {
      results = results.filter((entry) => entry.linkedBotIds.includes(input.botId!))
    }
    return results
  }
}
