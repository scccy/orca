import type { HindsightHttpClient } from './hindsight-client.js'
import type { HindsightPageTreeNode } from './hindsight-types.js'
import type {
  MemoryBrowseInput,
  MemoryBrowseResult,
  MemoryForgetInput,
  MemoryForgetResult,
  MemoryPageSummary,
  MemoryProviderDiagnosis,
  MemoryProviderStatus,
  MemoryScopeContext
} from './memory-provider-spi.js'
import { resolveScopeTags } from './session-staging.js'
import { botMemoryBankId } from './shared-knowledge.js'

export function flattenPageTree(
  nodes: HindsightPageTreeNode[],
  folder?: string
): MemoryPageSummary[] {
  const pages: MemoryPageSummary[] = []
  for (const node of nodes) {
    if (node.kind === 'page') {
      pages.push({
        id: node.id,
        name: node.name,
        ...(node.description ? { description: node.description } : {}),
        ...(folder ? { folder } : {}),
        ...(node.tags?.length ? { tags: node.tags } : {}),
        ...(typeof node.is_stale === 'boolean' ? { isStale: node.is_stale } : {})
      })
    }
    if (node.children?.length) {
      pages.push(...flattenPageTree(node.children, node.kind === 'folder' ? node.name : folder))
    }
  }
  return pages
}

export async function forgetMemories(
  client: HindsightHttpClient,
  scope: MemoryScopeContext,
  input: MemoryForgetInput
): Promise<MemoryForgetResult> {
  const bankId = botMemoryBankId(scope.botId)
  if (input.clearAll) {
    await client.clearMemories(bankId)
    return { bankId, deletedDocumentIds: [], clearedAll: true }
  }
  const targets = new Set<string>()
  if (input.documentId) {
    targets.add(input.documentId)
  }
  if (input.query) {
    const found = await client.recall(bankId, {
      query: input.query,
      tags: resolveScopeTags(scope),
      tags_match: 'any'
    })
    for (const item of (found.results ?? []).slice(0, input.limit ?? 10)) {
      if (item.document_id) {
        targets.add(item.document_id)
      }
    }
  }
  const deletedDocumentIds: string[] = []
  for (const docId of targets) {
    await client.deleteDocument(bankId, docId)
    deletedDocumentIds.push(docId)
  }
  return { bankId, deletedDocumentIds, clearedAll: false }
}

export async function browseBank(
  client: HindsightHttpClient,
  scope: MemoryScopeContext,
  input: MemoryBrowseInput = {}
): Promise<MemoryBrowseResult> {
  const bankId = botMemoryBankId(scope.botId)
  const kind = input.kind ?? 'all'

  let pages: MemoryPageSummary[] = []
  if (kind === 'all' || kind === 'pages') {
    const roots = await client.getPageTree(bankId)
    pages = flattenPageTree(roots)
    if (input.query) {
      const needle = input.query.toLowerCase()
      pages = pages.filter(
        (p) =>
          p.name.toLowerCase().includes(needle) ||
          (p.description ?? '').toLowerCase().includes(needle)
      )
    }
  }

  const docsRes =
    kind === 'all' || kind === 'documents'
      ? await client.listDocuments(bankId, {
          q: input.query,
          limit: input.limit ?? 50,
          offset: input.offset ?? 0
        })
      : { items: [] }

  return {
    bankId,
    pages,
    documents: (docsRes.items ?? []).map((d) => ({
      id: d.id,
      tags: d.tags,
      textLength: d.text_length,
      memoryUnitCount: d.memory_unit_count,
      updatedAt: d.updated_at
    })),
    pagesSupported: client.pagesSupported !== false
  }
}

export async function readProviderStatus(
  client: HindsightHttpClient,
  scope: MemoryScopeContext,
  degradedState: { degraded: boolean; reason?: string }
): Promise<MemoryProviderStatus> {
  const bankId = botMemoryBankId(scope.botId)
  try {
    const health = await client.health()
    const version = await client.version()
    let bankExists = false
    let linkedKBIds: string[] = []
    try {
      const cfg = await client.getBankConfig(bankId)
      bankExists = cfg !== null
      const kbs = cfg?.config.knowledge_banks ?? cfg?.overrides.knowledge_banks
      linkedKBIds = Array.isArray(kbs) ? kbs.filter((x): x is string => typeof x === 'string') : []
    } catch {
      bankExists = false
    }
    const knowledgeBanks = version.features?.knowledge_banks !== false
    const degraded = !health.ok || degradedState.degraded || !knowledgeBanks
    const degradedReason = !health.ok
      ? `Health check failed (${health.status})`
      : !knowledgeBanks
        ? 'Server features.knowledge_banks is disabled'
        : degradedState.reason

    return {
      providerId: 'hindsight',
      reachable: health.ok,
      degraded,
      ...(degradedReason ? { degradedReason } : {}),
      latencyMs: health.latencyMs,
      apiVersion: version.api_version,
      bankId,
      bankExists,
      linkedKBIds,
      features: {
        knowledgeBanks,
        bankConfigApi: version.features?.bank_config_api !== false,
        pages: client.pagesSupported !== false,
        observations: version.features?.observations !== false
      }
    }
  } catch (err) {
    return {
      providerId: 'hindsight',
      reachable: false,
      degraded: true,
      degradedReason: err instanceof Error ? err.message : String(err),
      latencyMs: 0,
      bankId,
      bankExists: false,
      linkedKBIds: [],
      features: {
        knowledgeBanks: false,
        bankConfigApi: false,
        pages: false,
        observations: false
      }
    }
  }
}

export async function diagnoseProvider(
  client: HindsightHttpClient,
  scope: MemoryScopeContext,
  degradedState: { degraded: boolean; reason?: string }
): Promise<MemoryProviderDiagnosis> {
  const status = await readProviderStatus(client, scope, degradedState)
  const checks: MemoryProviderDiagnosis['checks'] = [
    {
      name: 'endpoint_health',
      ok: status.reachable,
      detail: status.reachable
        ? `Reachable (${status.latencyMs}ms, api=${status.apiVersion ?? 'unknown'})`
        : (status.degradedReason ?? 'Unreachable')
    },
    {
      name: 'memory_bank',
      ok: status.bankExists,
      detail: status.bankExists
        ? `Memory bank ${status.bankId} configured`
        : `Memory bank ${status.bankId} not initialized yet`
    },
    {
      name: 'knowledge_banks_feature',
      ok: status.features.knowledgeBanks,
      detail: status.features.knowledgeBanks
        ? `Linked KBs: ${status.linkedKBIds.length > 0 ? status.linkedKBIds.join(', ') : 'none'}`
        : 'Knowledge Banks feature disabled on Hindsight server (degraded mode)'
    }
  ]
  return { ...status, checks }
}
