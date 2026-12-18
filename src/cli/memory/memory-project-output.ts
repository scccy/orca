function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

export function formatMemoryProjectResult(action: string, result: unknown): string {
  const value = recordOf(result)
  if (action === 'list-kbs') {
    if (!value.supported) {
      return `Project knowledge unsupported: ${String(value.degradedReason ?? 'unknown')}`
    }
    const kbs = Array.isArray(value.kbs) ? value.kbs : []
    if (kbs.length === 0) {
      return 'No project knowledge bases.'
    }
    return kbs
      .map((entry) => {
        const kb = recordOf(entry)
        return `${String(kb.projectKey)}\t${String(kb.kbId)}\t${String(kb.name)}`
      })
      .join('\n')
  }
  if (action === 'create-kb') {
    if (!value.supported) {
      return `Project knowledge unsupported: ${String(value.degradedReason ?? 'unknown')}`
    }
    return `${String(value.projectKey)}\t${String(value.kbId)}\t${value.created ? 'Created.' : 'Existing.'}`
  }
  if (action === 'list') {
    const documents = Array.isArray(value.documents) ? value.documents : []
    if (!value.supported) {
      return `Project knowledge unsupported: ${String(value.degradedReason ?? 'unknown')}`
    }
    if (documents.length === 0) {
      return 'No project documents.'
    }
    return documents
      .map((entry) => {
        const document = recordOf(entry)
        return `${String(document.documentId)}\t${String(document.kbId)}\t${String(document.title)}`
      })
      .join('\n')
  }
  if (action === 'get' || action === 'create' || action === 'update') {
    const document = value.document === undefined ? null : recordOf(value.document)
    if (!value.supported) {
      return `Project knowledge unsupported: ${String(value.degradedReason ?? 'unknown')}`
    }
    return document
      ? `${String(document.documentId)}\t${String(document.kbId)}\t${String(document.title)}\n${String(document.content)}`
      : 'Project document not found.'
  }
  if (action === 'delete' || action === 'delete-kb') {
    if (!value.supported) {
      return `Project knowledge unsupported: ${String(value.degradedReason ?? 'unknown')}`
    }
    return value.deleted ? 'Deleted.' : 'Nothing deleted.'
  }
  if (action === 'bind' || action === 'unbind') {
    if (!value.supported) {
      return `Project knowledge unsupported: ${String(value.degradedReason ?? 'unknown')}`
    }
    return action === 'bind'
      ? value.bound
        ? `Bound ${String(value.botId)} to ${String(value.projectKey)} (${String(value.providerId)}).`
        : 'Project knowledge base was not bound.'
      : value.unlinked
        ? `Unbound ${String(value.botId)} from ${String(value.projectKey)} (${String(value.providerId)}).`
        : 'Project knowledge base was not unbound.'
  }
  return JSON.stringify(result, null, 2)
}

export function formatMemoryDispatchResult(result: unknown): string {
  const value = recordOf(result)
  if (value.ok !== true) {
    return `Dispatch access denied (${String(value.reason ?? 'unknown')}): ${String(value.message ?? '')}`
  }
  const ctx = recordOf(value.ctx)
  const caller = recordOf(ctx.caller)
  const permissions = recordOf(ctx.permissions)
  const tools = recordOf(value.tools)
  const servers = Array.isArray(tools.servers) ? tools.servers : []
  const lines = [
    `Bot: ${String(ctx.botName)} (${String(ctx.botId)})`,
    `Project: ${String(ctx.projectKey)}`,
    `Worktree: ${String(ctx.worktreeId ?? '-')}`,
    `Run: ${String(ctx.runId)}`,
    `Dispatch: ${String(ctx.dispatchId)}`,
    `Caller: ${String(caller.kind)}:${String(caller.id)}`,
    `Session: ${String(ctx.sessionId)} (${String(ctx.sessionRole)})`,
    `Permissions: botPrivate=${String(permissions.botPrivate)} botProject=${String(permissions.botProject)} projectShared=${String(permissions.projectShared)} sessionScratch=${String(permissions.sessionScratch)}`,
    ...servers.map((entry) => {
      const server = recordOf(entry)
      return `MCP: ${String(server.name)} ${String(server.url)}`
    })
  ]
  return lines.join('\n')
}
