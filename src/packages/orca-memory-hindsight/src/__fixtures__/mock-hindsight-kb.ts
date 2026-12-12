export type StoredKnowledgeDoc = {
  document_id: string
  text: string
  filename: string
  tags: string[]
}

export function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function handleKnowledgeBankRoute(
  knowledgeBanks: Map<string, StoredKnowledgeDoc[]>,
  method: string,
  pathname: string,
  body: Record<string, unknown> | undefined,
  send: (status: number, payload: unknown) => void
): void {
  const rest = pathname.slice('/v1/default/knowledge-banks'.length)
  if (method === 'POST' && (rest === '' || rest === '/')) {
    const kbId = String(body?.bank_id ?? '')
    if (knowledgeBanks.has(kbId)) {
      return send(409, { detail: 'Knowledge bank already exists' })
    }
    knowledgeBanks.set(kbId, [])
    return send(200, { bank_id: kbId, document_count: 0, passage_count: 0 })
  }

  const parts = rest.split('/').filter(Boolean).map(decodeURIComponent)
  const kbId = parts[0]
  if (!kbId || !knowledgeBanks.has(kbId)) {
    return send(404, { detail: `Knowledge bank '${kbId ?? ''}' not found` })
  }
  const docs = knowledgeBanks.get(kbId)!

  if (method === 'GET' && parts.length === 1) {
    return send(200, { bank_id: kbId, document_count: docs.length, passage_count: docs.length })
  }
  if (method === 'GET' && parts.length === 2 && parts[1] === 'documents') {
    return send(200, { documents: docs, total: docs.length })
  }
  if (method === 'POST' && parts.length === 2 && parts[1] === 'ingest') {
    const items = Array.isArray(body?.items) ? body.items.filter(isRecordValue) : []
    const document_ids: string[] = []
    const unchanged_document_ids: string[] = []
    for (const item of items) {
      const docId = String(item.document_id ?? `doc-${docs.length + 1}`)
      const text = String(item.text ?? '')
      const tags = Array.isArray(item.tags) ? item.tags.map(String) : []
      const filename = String(item.filename ?? `${docId}.md`)
      const idx = docs.findIndex((d) => d.document_id === docId)
      if (idx !== -1 && docs[idx].text === text) {
        unchanged_document_ids.push(docId)
      } else if (idx !== -1) {
        docs[idx] = { document_id: docId, text, filename, tags }
      } else {
        docs.push({ document_id: docId, text, filename, tags })
      }
      document_ids.push(docId)
    }
    return send(200, { document_ids, operation_ids: [], unchanged_document_ids })
  }
  return send(404, { detail: 'Not Found' })
}
