import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import type {
  MemoryRecallResult,
  MemoryTurnMessage
} from '../../shared/memory-providers/memory-provider-schemas'

export function extractMessageText(message: AgentJournalMessageItem): string {
  return message.blocks
    .map((block) => (block.type === 'text' ? block.text : ''))
    .filter((text) => text.trim().length > 0)
    .join('\n')
    .trim()
}

export function resolveMemoryRecallTimeoutMs(
  baseTimeoutMs: number,
  auth?: { adminConfig?: Readonly<Record<string, unknown>> }
): number {
  const configured = Number(auth?.adminConfig?.reflectTimeoutMs)
  return Number.isFinite(configured) && configured > 0
    ? Math.min(60_000, Math.max(baseTimeoutMs, configured + 500))
    : baseTimeoutMs
}

export function formatRecallResult(
  providerName: string,
  result: MemoryRecallResult | null
): string | null {
  if (!result) {
    return null
  }
  const formatted = result.formattedContext?.trim()
  if (formatted) {
    return `[Orca: external memory (${providerName})]\n${formatted}`
  }
  if (!result.items || result.items.length === 0) {
    return null
  }
  const lines = result.items
    .map((item) => {
      const prefix = item.uri ? `[${item.uri}] ` : item.scope ? `[${item.scope}] ` : ''
      return `- ${prefix}${item.content.trim()}`
    })
    .filter((line) => line.length > 2)
  if (lines.length === 0) {
    return null
  }
  return `[Orca: external memory (${providerName})]\n${lines.join('\n')}`
}

export function scrubTurnMessagesWithSecrets(
  messages: readonly MemoryTurnMessage[],
  knownSecrets: readonly string[]
): MemoryTurnMessage[] {
  const secrets = knownSecrets.filter((secret) => secret.length >= 6)
  const scrub = (value: string): string => {
    let next = redactSecretLike(value)
    for (const secret of secrets) {
      if (next.includes(secret)) {
        next = next.split(secret).join('[redacted-secret]')
      }
    }
    return next
  }
  return messages.map((message) => ({
    ...message,
    text: scrub(message.text),
    ...(message.toolCalls
      ? {
          toolCalls: message.toolCalls.map((call) => ({
            ...call,
            ...(call.summary !== undefined ? { summary: scrub(call.summary) } : {})
          }))
        }
      : {})
  }))
}

export function extractMemoryTurnMessagesFromItems(
  items: readonly { body: AgentJournalItemBody; createdAt?: number }[]
): MemoryTurnMessage[] {
  const messages: MemoryTurnMessage[] = []
  const pendingTools: { name: string; summary?: string }[] = []

  for (const item of items) {
    const { body } = item
    if (body.kind === 'tool-call') {
      pendingTools.push({ name: body.name })
      continue
    }
    if (body.kind !== 'message') {
      continue
    }
    const text = body.blocks
      .map((block) => (block.type === 'text' ? block.text : ''))
      .filter((part) => part.trim().length > 0)
      .join('\n')
      .trim()
    if (!text && pendingTools.length === 0) {
      continue
    }
    const role = body.role === 'assistant' ? 'assistant' : body.role === 'user' ? 'user' : 'system'
    const entry: MemoryTurnMessage = {
      role,
      text,
      ...(item.createdAt !== undefined ? { timestamp: item.createdAt } : {}),
      ...(role === 'assistant' && pendingTools.length > 0
        ? { toolCalls: pendingTools.splice(0) }
        : {})
    }
    messages.push(entry)
  }

  return messages
}
