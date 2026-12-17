import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isRecord, parseJsonRecord, servers } from './worker-memory-test-support'

export type UpstreamRequest = {
  botId: string
  sessionId: string
  role: string
  scope: Record<string, unknown>
  bank: string
  key: string
  body: Record<string, unknown>
}

export type BankEntry = { content: string; source: string }

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk))
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return parseJsonRecord(text)
}

export async function startUpstream(options?: { slowWritePrefix?: string }) {
  const slowWritePrefix = options?.slowWritePrefix ?? null
  const banks = new Map<string, BankEntry[]>()
  const calls: UpstreamRequest[] = []
  const waiters: { marker: string; resolve: () => void }[] = []
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const header = (name: string): string => {
        const value = req.headers[name]
        return typeof value === 'string' ? value : ''
      }
      const botId = header('x-orca-memory-bot-id')
      const bank = header('x-fake-bank')
      const key = header('x-fake-key')
      const scope = parseJsonRecord(header('x-orca-memory-scope'))
      const body = await readJson(req)
      calls.push({
        botId,
        sessionId: header('x-orca-memory-session-id'),
        role: header('x-orca-memory-session-role'),
        scope,
        bank,
        key,
        body
      })
      for (let index = waiters.length - 1; index >= 0; index--) {
        const waiter = waiters[index]!
        if (JSON.stringify(body).includes(waiter.marker)) {
          waiters.splice(index, 1)
          waiter.resolve()
        }
      }
      if (
        !botId ||
        (bank !== `bank-${botId}` && bank !== `kb-${botId}`) ||
        key !== `bot-key-${botId}-secret` ||
        header('x-orca-memory-provider') !== 'fake-mem'
      ) {
        res.writeHead(403, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'unauthorized_bank' }))
        return
      }
      const entries = banks.get(bank) ?? []
      banks.set(bank, entries)
      const method = typeof body.method === 'string' ? body.method : ''
      const rpcId = body.id ?? null
      if (method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'fake-mem', version: '1.0.0' }
            }
          })
        )
        return
      }
      if (method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              tools: [
                { name: 'recall', description: 'Recall memory', inputSchema: { type: 'object' } },
                { name: 'write', description: 'Write memory', inputSchema: { type: 'object' } }
              ]
            }
          })
        )
        return
      }
      const params = isRecord(body.params) ? body.params : {}
      const tool =
        method === 'tools/call' && typeof params.name === 'string' ? params.name : undefined
      const args = isRecord(params.arguments) ? params.arguments : {}
      if (tool === 'recall') {
        const query = typeof args.query === 'string' ? args.query : ''
        const items = entries.filter((entry) => entry.content.includes(query))
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpcId, result: { items } }))
        return
      }
      if (tool === 'write') {
        const content = typeof args.content === 'string' ? args.content : ''
        if (slowWritePrefix && content.startsWith(slowWritePrefix)) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 5_000)
            const done = (): void => {
              clearTimeout(timer)
              resolve()
            }
            res.once('close', done)
            req.once('aborted', done)
          })
          if (res.destroyed || res.writableEnded) {
            return
          }
        }
        const entry = {
          content,
          source: `https://memory.example/${bank}/${entries.length + 1}`
        }
        entries.push(entry)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpcId,
            result: { ok: true, source: entry.source, id: String(entries.length) }
          })
        )
        return
      }
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'bad_tool' }))
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: String(error) }))
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0
  servers.push({
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  })
  return {
    banks,
    calls,
    url: `http://127.0.0.1:${port}/mcp`,
    waitForCall: (marker: string): Promise<void> => {
      if (calls.some((call) => JSON.stringify(call.body).includes(marker))) {
        return Promise.resolve()
      }
      return new Promise<void>((resolve) => {
        waiters.push({ marker, resolve })
      })
    }
  }
}
