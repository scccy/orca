import { createHash } from 'node:crypto'
import type { HindsightHttpClient } from './hindsight-client.js'
import { HindsightUnsupportedCapabilityError } from './hindsight-types.js'
import type {
  BotReference,
  IngestProjectDocsResult,
  ProjectDescriptor,
  ProjectDocSource,
  SharedKnowledgeApi
} from './memory-provider-spi.js'

const HASH_TAG_PREFIX = 'sha256:'

export function projectKnowledgeBankId(projectKey: string): string {
  return `kb::proj::${projectKey}`
}

export function botMemoryBankId(botId: string): string {
  return `orca::bot::${botId}`
}

export function contentSha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

export class HindsightSharedKnowledge implements SharedKnowledgeApi {
  private readonly client: HindsightHttpClient
  private readonly knownHashes = new Map<string, string>()

  constructor(client: HindsightHttpClient) {
    this.client = client
  }

  private async assertKnowledgeBanksSupported(): Promise<void> {
    const ver = this.client.cachedVersion ?? (await this.client.version())
    if (ver.features && ver.features.knowledge_banks === false) {
      throw new HindsightUnsupportedCapabilityError(
        'knowledge_banks',
        'Server advertised features.knowledge_banks=false'
      )
    }
  }

  async ensureProjectKB(project: ProjectDescriptor): Promise<{ kbId: string; created: boolean }> {
    await this.assertKnowledgeBanksSupported()
    const kbId = projectKnowledgeBankId(project.projectKey)
    const existing = await this.client.getKnowledgeBank(kbId)
    if (existing) {
      return { kbId, created: false }
    }
    await this.client.createKnowledgeBank(kbId)
    return { kbId, created: true }
  }

  async ingestProjectDocs(
    kbId: string,
    sources: ProjectDocSource[]
  ): Promise<IngestProjectDocsResult> {
    await this.assertKnowledgeBanksSupported()
    if (sources.length === 0) {
      return { kbId, ingestedDocumentIds: [], skippedUnchangedDocumentIds: [], operationIds: [] }
    }

    const remoteDocs = await this.client.listKnowledgeBankDocuments(kbId)
    const remoteHashes = new Map<string, string>()
    for (const doc of remoteDocs.documents ?? []) {
      const hashTag = (doc.tags ?? []).find((t) => t.startsWith(HASH_TAG_PREFIX))
      if (hashTag) {
        remoteHashes.set(doc.document_id, hashTag.slice(HASH_TAG_PREFIX.length))
      }
    }

    const skippedUnchangedDocumentIds: string[] = []
    const toIngest: { source: ProjectDocSource; hash: string }[] = []

    for (const source of sources) {
      const hash = contentSha256(source.content)
      const cacheKey = `${kbId}::${source.documentId}`
      const existingHash = remoteHashes.get(source.documentId) ?? this.knownHashes.get(cacheKey)
      if (existingHash === hash) {
        skippedUnchangedDocumentIds.push(source.documentId)
        continue
      }
      toIngest.push({ source, hash })
    }

    if (toIngest.length === 0) {
      return { kbId, ingestedDocumentIds: [], skippedUnchangedDocumentIds, operationIds: [] }
    }

    const items = toIngest.map(({ source, hash }) => {
      const baseTags = (source.tags ?? []).filter((t) => !t.startsWith(HASH_TAG_PREFIX))
      return {
        document_id: source.documentId,
        text: source.content,
        filename: source.filename ?? `${source.documentId}.md`,
        tags: [...baseTags, `${HASH_TAG_PREFIX}${hash}`],
        ...(source.strategy ? { strategy: source.strategy } : {})
      }
    })

    const res = await this.client.ingestKnowledgeTexts(kbId, items, false)
    const serverUnchanged = new Set(res.unchanged_document_ids ?? [])
    const ingestedDocumentIds: string[] = []

    for (const { source, hash } of toIngest) {
      this.knownHashes.set(`${kbId}::${source.documentId}`, hash)
      if (serverUnchanged.has(source.documentId)) {
        skippedUnchangedDocumentIds.push(source.documentId)
      } else {
        ingestedDocumentIds.push(source.documentId)
      }
    }

    return {
      kbId,
      ingestedDocumentIds,
      skippedUnchangedDocumentIds,
      operationIds: res.operation_ids ?? []
    }
  }

  async linkBotToProjectKB(
    botRef: BotReference,
    kbId: string,
    permission: 'ro'
  ): Promise<{ bankId: string; linkedKBIds: string[] }> {
    if (permission !== 'ro') {
      throw new Error(
        `Hindsight linked knowledge banks only support "ro" permission, got "${String(permission)}"`
      )
    }
    await this.assertKnowledgeBanksSupported()
    const bankId = botMemoryBankId(botRef.botId)
    await this.client.ensureMemoryBank(bankId, `Orca Bot ${botRef.botId}`)
    const current = await this.listLinkedKBs(botRef)
    const next = current.includes(kbId) ? current : [...current, kbId]
    if (next.length !== current.length) {
      await this.client.patchBankConfig(bankId, { knowledge_banks: next })
    }
    return { bankId, linkedKBIds: next }
  }

  async unlinkBotFromProjectKB(
    botRef: BotReference,
    kbId: string
  ): Promise<{ bankId: string; linkedKBIds: string[] }> {
    const bankId = botMemoryBankId(botRef.botId)
    const current = await this.listLinkedKBs(botRef)
    const next = current.filter((id) => id !== kbId)
    if (next.length !== current.length) {
      await this.client.patchBankConfig(bankId, { knowledge_banks: next })
    }
    return { bankId, linkedKBIds: next }
  }

  async listLinkedKBs(botRef: BotReference): Promise<string[]> {
    const bankId = botMemoryBankId(botRef.botId)
    const cfg = await this.client.getBankConfig(bankId)
    if (!cfg) {
      return []
    }
    const list = cfg.config.knowledge_banks ?? cfg.overrides.knowledge_banks
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
  }
}
