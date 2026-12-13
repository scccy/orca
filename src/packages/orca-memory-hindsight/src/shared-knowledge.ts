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

type KnowledgeCache = {
  linkedBotsByKb: Map<string, Set<string>>
  knownKbMeta: Map<
    string,
    { projectKey: string; name: string; docCount?: number; lastSyncedAt?: string }
  >
}

export class HindsightSharedKnowledge implements SharedKnowledgeApi {
  private readonly defaultClient: HindsightHttpClient
  private readonly resolveClient: (auth?: SharedKnowledgeAuth) => HindsightHttpClient
  private readonly backendCaches = new Map<string, KnowledgeCache>()

  private cacheFor(client: HindsightHttpClient): KnowledgeCache {
    let cache = this.backendCaches.get(client.endpoint)
    if (!cache) {
      cache = { linkedBotsByKb: new Map(), knownKbMeta: new Map() }
      this.backendCaches.set(client.endpoint, cache)
    }
    return cache
  }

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
    this.cacheFor(client).knownKbMeta.set(kbId, {
      ...this.cacheFor(client).knownKbMeta.get(kbId),
      projectKey: input.projectKey,
      name,
      ...(existing?.document_count !== undefined ? { docCount: existing.document_count } : {})
    })
    if (existing) {
      return { kbId, created: false }
    }
    await client.createKnowledgeBank(kbId)
    this.cacheFor(client).knownKbMeta.set(kbId, {
      ...this.cacheFor(client).knownKbMeta.get(kbId),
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
    const { skippedIds, toIngest, items } = diffKnowledgeDocs(sources, remoteDocs.documents ?? [])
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

    for (const { source } of toIngest) {
      if (serverUnchanged.has(source.documentId)) {
        skippedIds.push(source.documentId)
      } else {
        ingestedDocumentIds.push(source.documentId)
      }
    }

    const projectKey = projectKeyFromKbId(kbId)
    const prevMeta = this.cacheFor(client).knownKbMeta.get(kbId)
    this.cacheFor(client).knownKbMeta.set(kbId, {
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

  async listBotLinkedKBIds(botId: string, auth?: SharedKnowledgeAuth): Promise<string[]> {
    const client = this.resolveClient(auth)
    const fromServer = await this.readBotLinkedKbIds(client, botId).catch(() => [])
    const cached: string[] = []
    for (const [kbId, bots] of this.cacheFor(client).linkedBotsByKb.entries()) {
      if (bots.has(botId)) {
        cached.push(kbId)
      }
    }
    return [...new Set([...fromServer, ...cached])]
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
    const bots = this.cacheFor(client).linkedBotsByKb.get(kbId) ?? new Set<string>()
    bots.add(input.botId)
    this.cacheFor(client).linkedBotsByKb.set(kbId, bots)
    if (!this.cacheFor(client).knownKbMeta.has(kbId)) {
      this.cacheFor(client).knownKbMeta.set(kbId, {
        projectKey: input.projectKey,
        name: input.projectKey
      })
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
    this.cacheFor(client).linkedBotsByKb.get(kbId)?.delete(input.botId)
    return { ok: true }
  }

  async listLinkedKBs(
    input: SharedKnowledgeListLinkedKBsInput = {}
  ): Promise<SharedKnowledgeProjectKbInfo[]> {
    const client = this.resolveClient(input)
    const kbsById = new Map<string, SharedKnowledgeProjectKbInfo>()

    const upsert = (kbId: string, patch: Partial<SharedKnowledgeProjectKbInfo>) => {
      const existing = kbsById.get(kbId)
      const localMeta = this.cacheFor(client).knownKbMeta.get(kbId)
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
            ...(this.cacheFor(client).linkedBotsByKb.get(kbId) ?? [])
          ])
        ],
        ...(docCount !== undefined ? { docCount } : {}),
        ...(lastSyncedAt ? { lastSyncedAt } : {})
      })
    }

    for (const [kbId, meta] of this.cacheFor(client).knownKbMeta.entries()) {
      upsert(kbId, { projectKey: meta.projectKey, name: meta.name })
    }
    const [remoteKbs, remoteBanks, directBotKbs] = await Promise.all([
      client.listKnowledgeBanks({ timeoutMs: 3_000 }).catch(() => []),
      client.listBanks().catch(() => []),
      input.botId
        ? this.readBotLinkedKbIds(client, input.botId).catch(() => [])
        : Promise.resolve([])
    ])
    for (const remote of remoteKbs) {
      upsert(
        remote.bank_id,
        remote.document_count !== undefined ? { docCount: remote.document_count } : {}
      )
    }
    for (const bank of remoteBanks) {
      const botId = botIdFromBankId(bank.bank_id)
      if (!botId) {
        continue
      }
      for (const kbId of bank.knowledge_banks ?? []) {
        upsert(kbId, { linkedBotIds: [botId] })
      }
    }
    if (input.botId) {
      for (const kbId of directBotKbs) {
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
