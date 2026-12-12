import type { HindsightHttpClient } from './hindsight-client.js'
import type { HindsightPageTreeNode } from './hindsight-types.js'
import type {
  HindsightDiagnosisDetails,
  MemoryBrowseEntry,
  MemoryBrowseInput,
  MemoryBrowseResult,
  MemoryForgetInput,
  MemoryForgetResult,
  MemoryPageSummary,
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

function parseHindsightUri(queryOrUri: string): { bankId?: string; documentId?: string } | null {
  if (!queryOrUri.startsWith('hindsight://')) {
    return null
  }
  const rest = queryOrUri.slice('hindsight://'.length)
  const slash = rest.indexOf('/')
  if (slash <= 0) {
    return null
  }
  return {
    bankId: decodeURIComponent(rest.slice(0, slash)),
    documentId: decodeURIComponent(rest.slice(slash + 1))
  }
}

export async function forgetMemories(
  client: HindsightHttpClient,
  input: MemoryForgetInput
): Promise<MemoryForgetResult> {
  const bankId = botMemoryBankId(input.ctx.botId)
  const target = input.queryOrUri.trim()
  if (target === '*') {
    await client.clearMemories(bankId)
    return { ok: true, removedCount: 0 }
  }
  const parsedUri = parseHindsightUri(target)
  if (parsedUri?.documentId) {
    await client.deleteDocument(bankId, parsedUri.documentId)
    return { ok: true, removedCount: 1 }
  }
  const targets = new Set<string>()
  const existingDocs = await client.listDocuments(bankId, { limit: 100 })
  const exactDoc = (existingDocs.items ?? []).find((doc) => doc.id === target)
  if (exactDoc) {
    targets.add(exactDoc.id)
  } else {
    const found = await client.recall(bankId, {
      query: target,
      tags: resolveScopeTags(input.ctx),
      tags_match: 'any'
    })
    for (const item of (found.results ?? []).slice(0, 10)) {
      if (item.document_id) {
        targets.add(item.document_id)
      }
    }
  }
  for (const docId of targets) {
    await client.deleteDocument(bankId, docId)
  }
  return { ok: true, removedCount: targets.size }
}

export async function browseBank(
  client: HindsightHttpClient,
  input: MemoryBrowseInput
): Promise<MemoryBrowseResult> {
  const bankId = botMemoryBankId(input.ctx.botId)
  const pathFilter = input.path?.trim().replace(/^\/+|\/+$/g, '') ?? ''
  const entries: MemoryBrowseEntry[] = []

  if (!pathFilter || pathFilter === 'pages' || pathFilter.startsWith('pages/')) {
    const roots = await client.getPageTree(bankId)
    const pages = flattenPageTree(roots)
    const needle = pathFilter.startsWith('pages/')
      ? pathFilter.slice('pages/'.length).toLowerCase()
      : ''
    for (const page of pages) {
      if (needle && !page.name.toLowerCase().includes(needle)) {
        continue
      }
      entries.push({
        path: `pages/${page.id}`,
        name: page.name,
        kind: 'item',
        ...(page.description ? { summary: page.description } : {})
      })
    }
  }

  if (!pathFilter || pathFilter === 'documents' || pathFilter.startsWith('documents/')) {
    const query = pathFilter.startsWith('documents/')
      ? pathFilter.slice('documents/'.length)
      : undefined
    const docsRes = await client.listDocuments(bankId, { q: query, limit: 50, offset: 0 })
    for (const doc of docsRes.items ?? []) {
      entries.push({
        path: `documents/${doc.id}`,
        name: doc.id,
        kind: 'item',
        summary: `${doc.memory_unit_count ?? 0} unit(s), ${doc.text_length ?? 0} chars`,
        ...(doc.updated_at ? { updatedAt: doc.updated_at } : {})
      })
    }
  }

  return { entries }
}

export async function readProviderStatus(
  client: HindsightHttpClient,
  scope: Partial<MemoryScopeContext> | undefined,
  degradedState: { degraded: boolean; reason?: string }
): Promise<MemoryProviderStatus> {
  if (!client.endpoint) {
    return {
      ok: false,
      state: 'unconfigured',
      message: 'Hindsight endpoint is not configured'
    }
  }

  const bankId = scope?.botId ? botMemoryBankId(scope.botId) : 'default'
  try {
    const health = await client.health()
    const version = await client.version()
    let bankExists = false
    let linkedKBIds: string[] = []
    if (scope?.botId) {
      try {
        const cfg = await client.getBankConfig(bankId)
        bankExists = cfg !== null
        const kbs = cfg?.config.knowledge_banks ?? cfg?.overrides.knowledge_banks
        linkedKBIds = Array.isArray(kbs)
          ? kbs.filter((x): x is string => typeof x === 'string')
          : []
      } catch {
        bankExists = false
      }
    }
    const knowledgeBanks = version.features?.knowledge_banks !== false
    const bankConfigApi = version.features?.bank_config_api !== false
    const pages = client.pagesSupported !== false
    const observations = version.features?.observations !== false
    const degraded = !health.ok || degradedState.degraded || !knowledgeBanks
    const degradedReason = !health.ok
      ? `Health check failed (${health.status})`
      : !knowledgeBanks
        ? 'Server features.knowledge_banks is disabled'
        : degradedState.reason

    const checks: HindsightDiagnosisDetails['checks'] = [
      {
        name: 'endpoint_health',
        ok: health.ok,
        detail: health.ok
          ? `Reachable (${health.latencyMs}ms, api=${version.api_version ?? 'unknown'})`
          : (degradedReason ?? 'Unreachable')
      },
      ...(scope?.botId
        ? [
            {
              name: 'memory_bank',
              ok: bankExists,
              detail: bankExists
                ? `Memory bank ${bankId} configured`
                : `Memory bank ${bankId} not initialized yet`
            }
          ]
        : []),
      {
        name: 'knowledge_banks_feature',
        ok: knowledgeBanks,
        detail: knowledgeBanks
          ? `Linked KBs: ${linkedKBIds.length > 0 ? linkedKBIds.join(', ') : 'none'}`
          : 'Knowledge Banks feature disabled on Hindsight server (degraded mode)'
      }
    ]

    const details: HindsightDiagnosisDetails = {
      apiVersion: version.api_version,
      bankId,
      bankExists,
      linkedKBIds,
      features: {
        knowledgeBanks,
        bankConfigApi,
        pages,
        observations
      },
      checks
    }

    const state = !health.ok ? 'error' : degraded ? 'degraded' : 'connected'
    const message =
      degradedReason ??
      `Connected to Hindsight ${version.api_version ?? ''} (${health.latencyMs}ms)`.trim()

    return {
      ok: health.ok,
      state,
      message,
      latencyMs: health.latencyMs,
      details
    }
  } catch (err) {
    return {
      ok: false,
      state: 'error',
      message: err instanceof Error ? err.message : String(err),
      latencyMs: 0,
      details: {
        bankId,
        bankExists: false,
        linkedKBIds: [],
        features: {
          knowledgeBanks: false,
          bankConfigApi: false,
          pages: false,
          observations: false
        },
        checks: [
          {
            name: 'endpoint_health',
            ok: false,
            detail: err instanceof Error ? err.message : String(err)
          }
        ]
      }
    }
  }
}
