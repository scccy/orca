import type {
  MemoryScopeContext,
  MemoryScopeDescriptor,
  TurnMessage
} from './memory-provider-spi.js'
import { botMemoryBankId, projectKnowledgeBankId } from './shared-knowledge.js'

const CORRECTION_RE = /^Correction:\s*(?:([^\n:]+?)\s*[:\n]|([^\s:]+))/i

export function slugifyTopic(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'topic'
  )
}

export function parseCorrectionTopic(content: string, explicitTopic?: string): string | undefined {
  if (explicitTopic && explicitTopic.trim()) {
    return explicitTopic.trim()
  }
  const match = CORRECTION_RE.exec(content.trim())
  return (match?.[1] ?? match?.[2])?.trim() || undefined
}

export function resolveScopeTags(ctx: MemoryScopeContext, extraTags?: string[]): string[] {
  const tags = new Set<string>(['scope:private'])
  if (ctx.projectKey) {
    tags.add(`project:${ctx.projectKey}`)
  }
  for (const tag of extraTags ?? []) {
    if (tag.trim()) {
      tags.add(tag.trim())
    }
  }
  return [...tags]
}

export function formatTurnMessages(messages: TurnMessage[]): string {
  return messages
    .filter((m) => m.content.trim().length > 0)
    .map((m) => `[${m.role}] ${m.content.trim()}`)
    .join('\n\n')
}

export function buildScopeSourceContext(ctx: MemoryScopeContext): string {
  const parts = [`orca`, `bot:${ctx.botId}`]
  if (ctx.projectKey) {
    parts.push(`project:${ctx.projectKey}`)
  }
  if (ctx.sessionId) {
    parts.push(`session:${ctx.sessionId}`)
  }
  return parts.join(':')
}

export function resolveAuthoritativeTargets(ctx: MemoryScopeContext): {
  memoryBankId: string
  kbId?: string
} {
  return {
    memoryBankId: botMemoryBankId(ctx.botId),
    ...(ctx.projectKey ? { kbId: projectKnowledgeBankId(ctx.projectKey) } : {})
  }
}

export function buildHindsightScopes(ctx: MemoryScopeContext): MemoryScopeDescriptor[] {
  const bankId = botMemoryBankId(ctx.botId)
  const kbId = ctx.projectKey ? projectKnowledgeBankId(ctx.projectKey) : undefined
  return [
    {
      id: 'l1-l2-memory-bank',
      layer: 'L1+L2',
      label: 'Bot Private & Project Memory Bank',
      target: `Bank: ${bankId}`,
      bankId,
      permission: 'rw',
      tags: resolveScopeTags(ctx),
      observationScopes: 'per_tag',
      active: true,
      description:
        'Merged L1+L2 Memory Bank using scope:private and project:<projectKey> tags with observationScopes="per_tag".'
    },
    {
      id: 'l3-project-kb',
      layer: 'L3',
      label: 'Project Shared Knowledge Bank (Native Link)',
      target: kbId ? `Knowledge Bank: ${kbId}` : 'Knowledge Bank: kb::proj::<projectKey>',
      kbId,
      linkedToBankId: bankId,
      permission: 'ro',
      active: Boolean(kbId),
      description:
        'Authoritative project Knowledge Bank natively linked read-only onto the bot Memory Bank for single-reflect retrieval.'
    },
    {
      id: 'l4-session-staging',
      layer: 'L4',
      label: 'Session Staging Buffer (Orca Local)',
      target: `Local buffer (${ctx.sessionId ?? 'default'})`,
      permission: 'local',
      active: true,
      description:
        'Local Orca turn staging buffer flushed incrementally to L1+L2 via retain without creating fragmented session banks.'
    }
  ]
}

export class LocalSessionStagingBuffer {
  private readonly buffers = new Map<string, TurnMessage[]>()

  private key(ctx: MemoryScopeContext): string {
    return `${ctx.botId}::${ctx.sessionId ?? 'default'}`
  }

  append(ctx: MemoryScopeContext, delta: TurnMessage[]): number {
    const k = this.key(ctx)
    const current = this.buffers.get(k) ?? []
    const next = [...current, ...delta]
    this.buffers.set(k, next)
    return next.length
  }

  drain(ctx: MemoryScopeContext): TurnMessage[] {
    const k = this.key(ctx)
    const messages = this.buffers.get(k) ?? []
    this.buffers.delete(k)
    return messages
  }

  pendingCount(ctx: MemoryScopeContext): number {
    return (this.buffers.get(this.key(ctx)) ?? []).length
  }
}
