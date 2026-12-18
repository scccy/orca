import type { Bot } from '../../shared/bot-types'
import type {
  MemoryMcpToolOperation,
  MemoryScopePermissions,
  MemorySessionMcpConfig
} from '../../shared/memory-providers/memory-provider-schemas'
import type { MemoryProviderService } from './memory-provider-service'
import type { DispatchAccessResult, DispatchAccessTrust } from './memory-dispatch-access'
import {
  resolveDispatchMemoryToolsFor,
  type DispatchMemoryToolsHost
} from './memory-dispatch-tools'
import { hasAnyMemoryPermission } from './memory-upstream-config-match'
import { intersectMemoryPermissions } from './worker-terminal-memory-channels'
import { createT02RpcFixture, type S08RpcDispatch } from './worker-memory-s08-rpc-fixture'
import { bindT02Structured, type S08Harness } from './worker-memory-s08-fixtures'
import type { setupHarness } from './worker-memory-test-harness'

export type GrantHarnessFactory = (
  options?: Parameters<typeof setupHarness>[0]
) => Promise<S08Harness>

export const ACCEPTANCE_TOOLS = [
  'experience.list',
  'experience.decide',
  'experience.promote',
  'experience.getMode'
]
export const EXPERIENCE_TOOLS = [...ACCEPTANCE_TOOLS, 'experience.setMode']
export const EXPERIENCE_TOOL_OPERATIONS: MemoryMcpToolOperation[] = [
  { name: 'recall', access: 'read', scope: 'botProject' },
  { name: 'write', access: 'write', scope: 'botProject' },
  { name: 'experience.list', access: 'read', scope: 'botPrivate' },
  { name: 'experience.decide', access: 'write', scope: 'botPrivate' },
  { name: 'experience.promote', access: 'write', scope: 'botPrivate' },
  { name: 'experience.getMode', access: 'read', scope: 'botPrivate' },
  { name: 'experience.setMode', access: 'write', scope: 'botProject' }
]

export type FixtureDispatchGrant = {
  dispatchId: string
  accountId: string
  botId: string
  projectKey: string
  providerId: string
  bankId: string
  runId: string
  worktreeId: string
  permissions: MemoryScopePermissions
  tools: string[]
  expiresAt: number
  revoked?: boolean
}

export type FixtureGrantState = {
  grants: FixtureDispatchGrant[]
  clock: { now: number }
}

function deny(message: string): DispatchAccessResult {
  return { ok: false, reason: 'caller_not_allowed', message }
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/** Fixture-only single-dispatch authorization layered on top of the production access checks. */
export function createFixtureDispatchAccess(
  value: S08Harness,
  state: FixtureGrantState
): (trust: DispatchAccessTrust, dispatchId: string) => Promise<DispatchAccessResult> {
  return async (trust, dispatchId) => {
    const base = await value.service.resolveDispatchAccess(trust, dispatchId)
    if (!base.ok || trust.kind !== 'user' || trust.via !== 'share') {
      return base
    }
    const grant = state.grants.find(
      (candidate) => candidate.dispatchId === dispatchId && candidate.accountId === trust.accountId
    )
    if (!grant) {
      return deny('No fixture single-dispatch authorization covers this user and dispatch.')
    }
    if (grant.revoked) {
      return deny('The fixture single-dispatch authorization was revoked.')
    }
    if (state.clock.now >= grant.expiresAt) {
      return deny('The fixture single-dispatch authorization expired.')
    }
    const binding = base.binding
    const bankId =
      binding.upstream.headers?.['x-fake-bank'] ?? String(binding.botConfig.bank_id ?? '')
    const matchesBinding =
      grant.botId === base.bot.id &&
      grant.dispatchId === binding.dispatchId &&
      grant.projectKey === binding.projectKey &&
      grant.projectKey === base.ctx.projectKey &&
      grant.providerId === binding.providerId &&
      grant.bankId === bankId &&
      grant.runId === binding.runId &&
      grant.worktreeId === (binding.worktreeId ?? '') &&
      grant.permissions.botPrivate === 'rw' &&
      grant.permissions.botProject === 'none' &&
      grant.permissions.sessionScratch === 'none' &&
      grant.permissions.projectShared === base.ctx.permissions.projectShared &&
      sameList(grant.tools, ACCEPTANCE_TOOLS)
    if (!matchesBinding) {
      return deny(
        'The fixture single-dispatch authorization no longer matches the original binding.'
      )
    }
    const permissions = intersectMemoryPermissions(binding.permissions, {
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: base.ctx.permissions.projectShared,
      sessionScratch: 'none'
    })
    if (!hasAnyMemoryPermission(permissions)) {
      return deny('The fixture single-dispatch authorization grants no tools.')
    }
    return { ...base, ctx: { ...base.ctx, permissions } }
  }
}

export function createFixtureRpcFixture(
  value: S08Harness,
  state: FixtureGrantState
): { dispatchTools: S08RpcDispatch } {
  const host: DispatchMemoryToolsHost = {
    resolveDispatchAccess: createFixtureDispatchAccess(value, state),
    registry: value.service.registry,
    relay: value.relay
  }
  const service = new Proxy(value.service, {
    get(target, property) {
      if (property === 'resolveDispatchMemoryTools') {
        return (input: Parameters<MemoryProviderService['resolveDispatchMemoryTools']>[0]) =>
          resolveDispatchMemoryToolsFor(host, input)
      }
      const member: unknown = Reflect.get(target, property, target)
      return typeof member === 'function' ? member.bind(target) : member
    }
  })
  return createT02RpcFixture(value, { memoryProviders: service })
}

export function shareScopeFor(
  accountId: string,
  botId = 'bot-a'
): { kind: 'bot-share'; botId: string; accountId: string } {
  return { kind: 'bot-share', botId, accountId }
}

export function acceptedAccountShare(accountId: string, shareId: string) {
  return {
    kind: 'account' as const,
    shareId,
    accountId,
    email: `${accountId}@example.test`,
    addedAt: 1,
    acceptedAt: 2
  }
}

export function seedGrantDispatches(value: S08Harness): void {
  value.db.exec(`
    INSERT INTO runs VALUES ('run-grant', 'chat-bot-a');
    INSERT INTO dispatch_contexts VALUES
      ('grant-d1', 'run-grant', 'chat-bot-a', 'grant-d1-worker', 70, 'dispatched'),
      ('grant-d2', 'run-grant', 'chat-bot-a', 'grant-d2-worker', 71, 'dispatched');
    INSERT INTO worker_dispatches VALUES ('grant-d1', 'W1', 70), ('grant-d2', 'W1', 71);
  `)
}

export async function linkGrantProject(
  value: S08Harness
): Promise<{ projectKey: string; botA: Bot }> {
  const projectKey = (
    await value.service.scopeResolver.resolveProjectKeyForDirectory(value.sharedDir)
  ).projectKey
  value.state.kbLinks = new Set()
  await value.provider.sharedKnowledge!.linkBotToProjectKB({
    botId: 'bot-a',
    projectKey,
    kbId: `kb-${projectKey}`,
    permission: 'rw'
  })
  const botA = value.bots[0]!
  botA.externalMemory!.linkedProjectKeys = [projectKey]
  botA.shares = [
    acceptedAccountShare('user-accept', 'share-user-accept'),
    acceptedAccountShare('user-other', 'share-user-other')
  ]
  return { projectKey, botA }
}

export function captureMcpConfigs(value: S08Harness): MemorySessionMcpConfig[] {
  const configs: MemorySessionMcpConfig[] = []
  const original = value.provider.getSessionMcpConfig
  if (!original) {
    throw new Error('Fake provider has no session MCP config')
  }
  value.provider.getSessionMcpConfig = async (ctx, auth) => {
    const config = await original(ctx, auth)
    if (config) {
      configs.push(config)
    }
    return config
  }
  return configs
}

export function bindGrantWorker(value: S08Harness, sessionId: string, dispatchId: string) {
  return bindT02Structured(value, sessionId, dispatchId)
}
