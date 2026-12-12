import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { isRecord } from './managed-blocks'
import { resolveProjectIdentityFromCwd, shouldDeferInOrca } from './project-identity'
import {
  MEMORY_CLI_TARGETS,
  type BridgeHookInput,
  type BridgeHookOutput,
  type MemoryBridgeConfig,
  type MemoryCliTarget
} from './types'

export const DEFAULT_BRIDGE_ENDPOINT = 'http://127.0.0.1:8888'
export const DEFAULT_BRIDGE_PROVIDER = 'hindsight'

export function bridgeConfigPath(homeDir = homedir()): string {
  return join(homeDir, '.orca', 'memory-bridge.json')
}

function isMemoryCliTarget(value: unknown): value is MemoryCliTarget {
  return typeof value === 'string' && MEMORY_CLI_TARGETS.some((t) => t === value)
}

export function readBridgeConfig(homeDir = homedir()): MemoryBridgeConfig | null {
  const path = bridgeConfigPath(homeDir)
  if (!existsSync(path)) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (
      !isRecord(parsed) ||
      parsed.version !== 1 ||
      typeof parsed.provider !== 'string' ||
      typeof parsed.endpoint !== 'string'
    ) {
      return null
    }
    return {
      version: 1,
      provider: parsed.provider,
      endpoint: parsed.endpoint,
      sharedKnowledgePrefix:
        typeof parsed.sharedKnowledgePrefix === 'string'
          ? parsed.sharedKnowledgePrefix
          : 'kb::proj::',
      deferInOrca: typeof parsed.deferInOrca === 'boolean' ? parsed.deferInOrca : true,
      deferOfficialDsh:
        typeof parsed.deferOfficialDsh === 'boolean' ? parsed.deferOfficialDsh : false,
      targets: Array.isArray(parsed.targets) ? parsed.targets.filter(isMemoryCliTarget) : [],
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString()
    }
  } catch {
    return null
  }
}

export function writeBridgeConfig(config: MemoryBridgeConfig, homeDir = homedir()): string {
  const path = bridgeConfigPath(homeDir)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  return path
}

export type MemoryBridgeBackend = {
  queryContext(params: {
    endpoint: string
    provider: string
    kbId: string
    projectKey: string
    prompt: string
    target: string
  }): Promise<string | null>
  retainTurn(params: {
    endpoint: string
    provider: string
    kbId: string
    projectKey: string
    sessionId?: string
    target: string
    messages: { role: string; content: string }[]
  }): Promise<boolean>
}

export class HttpMemoryBridgeBackend implements MemoryBridgeBackend {
  private readonly fetchImpl: typeof fetch

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl
  }

  async queryContext(params: {
    endpoint: string
    provider: string
    kbId: string
    projectKey: string
    prompt: string
    target: string
  }): Promise<string | null> {
    if (params.provider !== DEFAULT_BRIDGE_PROVIDER || !params.prompt.trim()) {
      return null
    }
    const base = params.endpoint.replace(/\/+$/, '')
    const res = await this.fetchImpl(
      `${base}/v1/default/knowledge-banks/${encodeURIComponent(params.kbId)}/search`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: params.prompt, max_tokens: 1024, budget: 'low' }),
        signal: AbortSignal.timeout(2500)
      }
    )
    if (!res.ok) {
      return null
    }
    const parsed: unknown = await res.json()
    const results = isRecord(parsed) && Array.isArray(parsed.results) ? parsed.results : []
    const lines = results
      .filter(isRecord)
      .map((r) => (typeof r.text === 'string' ? r.text.trim() : ''))
      .filter(Boolean)
      .slice(0, 5)
    return lines.length > 0
      ? `Shared Project Knowledge (${params.kbId}):\n${lines.join('\n')}`
      : null
  }

  async retainTurn(params: {
    endpoint: string
    provider: string
    kbId: string
    projectKey: string
    sessionId?: string
    target: string
    messages: { role: string; content: string }[]
  }): Promise<boolean> {
    if (params.provider !== DEFAULT_BRIDGE_PROVIDER) {
      return false
    }
    const content = params.messages
      .filter((m) => m.content.trim().length > 0)
      .map((m) => `[${m.role}] ${m.content.trim()}`)
      .join('\n\n')
    if (!content) {
      return false
    }
    const base = params.endpoint.replace(/\/+$/, '')
    const bankId = `orca::cli::${params.target}`
    const res = await this.fetchImpl(
      `${base}/v1/default/banks/${encodeURIComponent(bankId)}/memories`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          async: true,
          items: [
            {
              content,
              context: `cli:${params.target}:project:${params.projectKey}`,
              document_id: `cli-turn::${params.sessionId ?? 'session'}::${Date.now()}`,
              tags: [`project:${params.projectKey}`, `cli:${params.target}`],
              observation_scopes: 'per_tag'
            }
          ]
        }),
        signal: AbortSignal.timeout(2500)
      }
    )
    return res.ok
  }
}

export async function runMemoryBridgeHook(
  input: BridgeHookInput,
  backend: MemoryBridgeBackend = new HttpMemoryBridgeBackend()
): Promise<BridgeHookOutput> {
  const env = input.env ?? process.env
  const cfg = readBridgeConfig(input.homeDir)
  const deferInOrca = cfg?.deferInOrca ?? true

  if (shouldDeferInOrca(env, deferInOrca)) {
    return {
      deferred: true,
      reason: 'ORCA_STRUCTURED_SESSION=1: yielding memory lifecycle to Orca Main'
    }
  }

  const identity = resolveProjectIdentityFromCwd(input.cwd ?? process.cwd())
  const endpoint = env.ORCA_MEMORY_ENDPOINT || cfg?.endpoint || DEFAULT_BRIDGE_ENDPOINT
  const provider = env.ORCA_MEMORY_PROVIDER || cfg?.provider || DEFAULT_BRIDGE_PROVIDER
  const kbId = cfg?.sharedKnowledgePrefix
    ? `${cfg.sharedKnowledgePrefix}${identity.projectKey}`
    : identity.kbId

  if (input.event === 'stop') {
    const retained =
      input.messages && input.messages.length > 0
        ? await backend
            .retainTurn({
              endpoint,
              provider,
              kbId,
              projectKey: identity.projectKey,
              sessionId: input.sessionId,
              target: input.target,
              messages: input.messages
            })
            .catch(() => false)
        : false
    return {
      deferred: false,
      projectKey: identity.projectKey,
      kbId,
      retained
    }
  }

  const injectedContext =
    input.prompt && input.prompt.trim()
      ? ((await backend
          .queryContext({
            endpoint,
            provider,
            kbId,
            projectKey: identity.projectKey,
            prompt: input.prompt,
            target: input.target
          })
          .catch(() => null)) ?? undefined)
      : undefined

  return {
    deferred: false,
    projectKey: identity.projectKey,
    kbId,
    ...(injectedContext ? { injectedContext } : {})
  }
}
