import { randomUUID } from 'node:crypto'

export type WorkerMemoryBindingKind = 'structured' | 'terminal'

export type WorkerMemoryBinding = {
  instanceId: string
  sessionId: string
  dispatchId: string
  botId: string | null
  kind: WorkerMemoryBindingKind
  agent?: string
  worktreeId?: string
  terminalHandle?: string
  launchDirectory?: string
  active: boolean
  revokedReason?: string
  toolsUnavailableReason?: string
  createdAt: number
}

export type BindWorkerMemoryInput = Omit<
  WorkerMemoryBinding,
  'instanceId' | 'active' | 'createdAt' | 'revokedReason' | 'toolsUnavailableReason'
>

/** Trusted host ledger: a worker session's bot comes from its dispatch, never from cwd. */
export class WorkerMemoryBindingRegistry {
  private readonly bindings = new Map<string, WorkerMemoryBinding>()

  bind(input: BindWorkerMemoryInput): WorkerMemoryBinding {
    const existing = this.bindings.get(input.sessionId)
    if (existing?.active) {
      if (existing.dispatchId === input.dispatchId && existing.botId === input.botId) {
        return existing
      }
      existing.active = false
      existing.revokedReason = 'superseded'
    }
    const binding: WorkerMemoryBinding = {
      ...input,
      instanceId: randomUUID(),
      active: true,
      createdAt: Date.now()
    }
    this.bindings.set(binding.sessionId, binding)
    return binding
  }

  get(sessionId: string): WorkerMemoryBinding | undefined {
    return this.bindings.get(sessionId)
  }

  findForSession(sessionId: string, lineageRootId?: string): WorkerMemoryBinding | undefined {
    const direct = this.bindings.get(sessionId)
    if (direct) {
      return direct
    }
    if (lineageRootId && lineageRootId !== sessionId) {
      return this.bindings.get(lineageRootId)
    }
    return undefined
  }

  active(sessionId: string): WorkerMemoryBinding | null {
    const binding = this.bindings.get(sessionId)
    return binding?.active ? binding : null
  }

  markToolsUnavailable(sessionId: string, reason: string): WorkerMemoryBinding | undefined {
    const binding = this.bindings.get(sessionId)
    if (binding?.active) {
      binding.toolsUnavailableReason = reason
    }
    return binding
  }

  revokeSession(sessionId: string, reason: string): WorkerMemoryBinding | undefined {
    const binding = this.bindings.get(sessionId)
    if (binding?.active) {
      binding.active = false
      binding.revokedReason = reason
    }
    return binding
  }

  revokeBinding(binding: WorkerMemoryBinding, reason: string): boolean {
    const current = this.bindings.get(binding.sessionId)
    if (!current?.active || current.instanceId !== binding.instanceId) {
      return false
    }
    current.active = false
    current.revokedReason = reason
    return true
  }

  revokeDispatch(dispatchId: string, reason: string): WorkerMemoryBinding[] {
    return this.revokeWhere((binding) => binding.dispatchId === dispatchId, reason)
  }

  revokeTerminal(
    terminalHandle: string,
    reason: string,
    options?: { exceptDispatchId?: string }
  ): WorkerMemoryBinding[] {
    return this.revokeWhere(
      (binding) =>
        binding.terminalHandle === terminalHandle &&
        (options?.exceptDispatchId === undefined ||
          binding.dispatchId !== options.exceptDispatchId),
      reason
    )
  }

  revokeBot(botId: string, reason: string): WorkerMemoryBinding[] {
    return this.revokeWhere((binding) => binding.botId === botId, reason)
  }

  listActive(): WorkerMemoryBinding[] {
    return [...this.bindings.values()].filter((binding) => binding.active)
  }

  clear(): void {
    this.bindings.clear()
  }

  private revokeWhere(
    matches: (binding: WorkerMemoryBinding) => boolean,
    reason: string
  ): WorkerMemoryBinding[] {
    const revoked: WorkerMemoryBinding[] = []
    for (const binding of this.bindings.values()) {
      if (binding.active && matches(binding)) {
        binding.active = false
        binding.revokedReason = reason
        revoked.push(binding)
      }
    }
    return revoked
  }
}
