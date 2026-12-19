import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { DESKTOP_RPC_CALLER, type RpcCallerIdentity } from '../callers/rpc-caller-identity'
import {
  CHAT_A,
  CHAT_B,
  PRBOT_CALLER,
  cleanupPrBotTestResources,
  resetPrBotTestStore
} from './memory-providers-prbots-kb-fixtures'
import { makeKnowledgeProvider } from './memory-providers-prbots-kb-fake-provider'
import { setupHarness } from './memory-providers-prbots-kb-harness.test-fixture'

type Harness = Awaited<ReturnType<typeof setupHarness>>
type RpcResponse = { ok: boolean; result?: unknown; error?: { message?: string } }

const OWNER_CALL_OPTIONS = { windowKey: 'main', clientKind: 'runtime' as const }

beforeEach(() => {
  resetPrBotTestStore()
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await cleanupPrBotTestResources()
})

function ownerCall(h: Harness) {
  return (method: string, params: Record<string, unknown>): Promise<RpcResponse> =>
    h.call(method, params, DESKTOP_RPC_CALLER, OWNER_CALL_OPTIONS) as Promise<RpcResponse>
}

function errorMessage(res: RpcResponse): string {
  return res.error?.message ?? ''
}

function providerWrites(h: Harness) {
  return h.fake.calls.filter(
    (call) => call.method === 'linkBotToProjectKB' || call.method === 'unlinkBotFromProjectKB'
  )
}

function linkedKeysSnapshot(h: Harness): string {
  return JSON.stringify(
    h.bots.map((bot) => ({ id: bot.id, keys: bot.externalMemory?.linkedProjectKeys ?? [] }))
  )
}

async function createProjectKb(
  h: Harness,
  projectKey: string,
  providerId = 'fake-mem'
): Promise<string> {
  const res = await ownerCall(h)('memoryProviders.syncProjectKb', {
    providerId,
    projectKey,
    projectName: `KB ${projectKey}`
  })
  expect(res).toMatchObject({ ok: true, result: { providerId, projectKey } })
  const kbId = (res.result as { kbId?: string }).kbId
  expect(kbId).toBeTruthy()
  return kbId!
}

describe('local desktop owner project knowledge base bindings', () => {
  it('binds and unbinds from the local desktop without a PRBot and revokes worker access', async () => {
    const h = await setupHarness()
    try {
      const { projectKey } = await h.service.scopeResolver.resolveProjectKeyForDirectory(h.dirA)
      const kbId = await createProjectKb(h, projectKey)
      expect(await ownerCall(h)('memoryProviders.listPrBots', {})).toMatchObject({
        ok: true,
        result: { projects: [] }
      })
      expect(await h.service.configStore.getPrBotAuthorization('bot-a')).toBeNull()

      const bound = await ownerCall(h)('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey,
        botId: 'bot-a',
        kbId,
        permission: 'ro',
        expectedBankId: 'orca::bot::bot-a'
      })
      expect(bound).toMatchObject({
        ok: true,
        result: {
          supported: true,
          bound: true,
          providerId: 'fake-mem',
          projectKey,
          botId: 'bot-a'
        }
      })
      expect(h.fake.kbs.get(kbId)!.linked.get('bot-a')).toBe('ro')
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys).toContain(projectKey)
      expect(await h.service.configStore.getPrBotAuthorization('bot-a')).toBeNull()

      const workerBinding = await h.service.bindWorkerMemory({
        sessionId: 'worker-owner-shared',
        dispatchId: 'dispatch-a',
        botId: 'bot-a',
        kind: 'structured',
        agent: 'codex',
        worktreeId: h.dirA,
        launchDirectory: h.dirA
      })
      const linkedTools = await h.service.resolveWorkerMemoryTools({
        binding: workerBinding,
        provider: 'codex',
        workspaceId: h.dirA,
        launchDirectory: h.dirA
      })
      expect(linkedTools.servers.length).toBeGreaterThan(0)

      const unbound = await ownerCall(h)('memoryProviders.unbindProjectKb', {
        providerId: 'fake-mem',
        projectKey,
        botId: 'bot-a',
        kbId,
        expectedBankId: 'orca::bot::bot-a'
      })
      expect(unbound).toMatchObject({
        ok: true,
        result: {
          supported: true,
          unlinked: true,
          providerId: 'fake-mem',
          projectKey,
          botId: 'bot-a'
        }
      })
      expect(h.fake.kbs.get(kbId)!.linked.has('bot-a')).toBe(false)
      expect(h.fake.kbs.has(kbId)).toBe(true)
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys ?? []).not.toContain(projectKey)
      const unlinkedTools = await h.service.resolveWorkerMemoryTools({
        binding: workerBinding,
        provider: 'codex',
        workspaceId: h.dirA,
        launchDirectory: h.dirA
      })
      expect(unlinkedTools.servers).toEqual([])
      expect(
        await h.service.scopeResolver.resolve(
          { sessionId: 'worker-owner-shared', workspaceId: h.dirA, launchDirectory: h.dirA },
          'runtime'
        )
      ).toBeNull()
    } finally {
      await h.cleanup()
    }
  })

  it('keeps shared-bank peers within one provider consistent and leaves other providers alone', async () => {
    const h = await setupHarness()
    try {
      const bankMem = makeKnowledgeProvider({ id: 'bank-mem', uniquePerBotFieldKey: 'bank_id' })
      h.service.registry.registerProvider(bankMem.provider)
      h.replaceBot('bot-a', (bot) => ({
        ...bot,
        externalMemory: {
          on: true,
          providerId: 'bank-mem',
          autoInjectMode: 'auto',
          botConfig: { bank_id: 'shared-bank' }
        }
      }))
      h.replaceBot('bot-c', (bot) => ({
        ...bot,
        externalMemory: {
          on: true,
          providerId: 'bank-mem',
          autoInjectMode: 'auto',
          botConfig: { bank_id: '  shared-bank  ' }
        }
      }))
      h.replaceBot('bot-b', (bot) => ({
        ...bot,
        externalMemory: {
          on: true,
          providerId: 'fake-mem',
          autoInjectMode: 'auto',
          botConfig: { bank_id: 'shared-bank' }
        }
      }))
      const res = await ownerCall(h)('memoryProviders.syncProjectKb', {
        providerId: 'bank-mem',
        projectKey: 'proj-bank',
        projectName: 'Bank Project'
      })
      const kbId = (res.result as { kbId?: string }).kbId
      expect(kbId).toBeTruthy()

      const bound = await ownerCall(h)('memoryProviders.bindProjectKb', {
        providerId: 'bank-mem',
        projectKey: 'proj-bank',
        botId: 'bot-a',
        kbId,
        expectedBankId: 'shared-bank'
      })
      expect(bound).toMatchObject({ ok: true, result: { supported: true, bound: true } })
      expect(bankMem.calls.filter((call) => call.method === 'linkBotToProjectKB')).toHaveLength(1)
      expect(bankMem.kbs.get(kbId!)!.linked.get('bot-a')).toBe('ro')
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys).toContain('proj-bank')
      expect(h.bots[2]!.externalMemory?.linkedProjectKeys).toContain('proj-bank')
      expect(h.bots[1]!.externalMemory?.linkedProjectKeys ?? []).not.toContain('proj-bank')

      const unbound = await ownerCall(h)('memoryProviders.unbindProjectKb', {
        providerId: 'bank-mem',
        projectKey: 'proj-bank',
        botId: 'bot-a',
        kbId,
        expectedBankId: 'shared-bank'
      })
      expect(unbound).toMatchObject({ ok: true, result: { supported: true, unlinked: true } })
      expect(bankMem.calls.filter((call) => call.method === 'unlinkBotFromProjectKB')).toHaveLength(
        1
      )
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys ?? []).not.toContain('proj-bank')
      expect(h.bots[2]!.externalMemory?.linkedProjectKeys ?? []).not.toContain('proj-bank')
    } finally {
      await h.cleanup()
    }
  })

  it('rejects a changed bank before any provider write and never uses expectedBankId as a write target', async () => {
    const h = await setupHarness()
    try {
      const bankMem = makeKnowledgeProvider({ id: 'bank-mem', uniquePerBotFieldKey: 'bank_id' })
      h.service.registry.registerProvider(bankMem.provider)
      for (const botId of ['bot-a', 'bot-c']) {
        h.replaceBot(botId, (bot) => ({
          ...bot,
          externalMemory: {
            on: true,
            providerId: 'bank-mem',
            autoInjectMode: 'auto',
            botConfig: { bank_id: 'bank-b' }
          }
        }))
      }
      const res = await ownerCall(h)('memoryProviders.syncProjectKb', {
        providerId: 'bank-mem',
        projectKey: 'proj-bank',
        projectName: 'Bank Project'
      })
      const kbId = (res.result as { kbId?: string }).kbId
      expect(kbId).toBeTruthy()
      const writesBefore = bankMem.calls.filter(
        (call) => call.method === 'linkBotToProjectKB' || call.method === 'unlinkBotFromProjectKB'
      ).length
      const keysBefore = linkedKeysSnapshot(h)

      const staleBind = await ownerCall(h)('memoryProviders.bindProjectKb', {
        providerId: 'bank-mem',
        projectKey: 'proj-bank',
        botId: 'bot-a',
        kbId,
        expectedBankId: 'bank-a'
      })
      expect(staleBind.ok).toBe(false)
      expect(errorMessage(staleBind)).toContain('memory bank changed')

      const staleUnbind = await ownerCall(h)('memoryProviders.unbindProjectKb', {
        providerId: 'bank-mem',
        projectKey: 'proj-bank',
        botId: 'bot-a',
        kbId,
        expectedBankId: 'bank-a'
      })
      expect(staleUnbind.ok).toBe(false)
      expect(errorMessage(staleUnbind)).toContain('memory bank changed')

      const missingExpected = await ownerCall(h)('memoryProviders.bindProjectKb', {
        providerId: 'bank-mem',
        projectKey: 'proj-bank',
        botId: 'bot-a',
        kbId
      })
      expect(missingExpected.ok).toBe(false)
      expect(errorMessage(missingExpected)).toContain('expectedBankId')

      expect(
        bankMem.calls.filter(
          (call) => call.method === 'linkBotToProjectKB' || call.method === 'unlinkBotFromProjectKB'
        )
      ).toHaveLength(writesBefore)
      expect(linkedKeysSnapshot(h)).toBe(keysBefore)
      expect(
        Object.fromEntries(h.bots.map((bot) => [bot.id, bot.externalMemory?.botConfig?.bank_id]))
      ).toMatchObject({ 'bot-a': 'bank-b', 'bot-c': 'bank-b' })
      expect(bankMem.kbs.get(kbId!)!.linked.size).toBe(0)
    } finally {
      await h.cleanup()
    }
  })

  it('keeps PRBot management authorization separate from owner read-only links', async () => {
    const h = await setupHarness()
    try {
      const kbId = await createProjectKb(h, 'proj-a')
      expect(
        await h.call(
          'memoryProviders.grantPrBotProject',
          { botId: 'bot-a', projectKey: 'proj-a' },
          DESKTOP_RPC_CALLER
        )
      ).toMatchObject({ ok: true })
      const before = await ownerCall(h)('memoryProviders.listPrBots', {})
      expect((before.result as { projects: unknown[] }).projects).toHaveLength(1)

      expect(
        await ownerCall(h)('memoryProviders.bindProjectKb', {
          providerId: 'fake-mem',
          projectKey: 'proj-a',
          botId: 'bot-b',
          kbId,
          expectedBankId: 'orca::bot::bot-b'
        })
      ).toMatchObject({ ok: true })
      expect(await ownerCall(h)('memoryProviders.listPrBots', {})).toMatchObject({
        ok: true,
        result: { projects: [{ botId: 'bot-a', projectKey: 'proj-a' }] }
      })
      expect(await h.service.configStore.getPrBotAuthorization('bot-b')).toBeNull()

      expect(
        await ownerCall(h)('memoryProviders.unbindProjectKb', {
          providerId: 'fake-mem',
          projectKey: 'proj-a',
          botId: 'bot-b',
          kbId,
          expectedBankId: 'orca::bot::bot-b'
        })
      ).toMatchObject({ ok: true })
      expect(await ownerCall(h)('memoryProviders.listPrBots', {})).toMatchObject({
        ok: true,
        result: { projects: [{ botId: 'bot-a', projectKey: 'proj-a' }] }
      })
    } finally {
      await h.cleanup()
    }
  })

  it('denies remote, paired, mobile, plugin, teammate and spoofed callers without provider writes', async () => {
    const h = await setupHarness()
    try {
      const kbId = await createProjectKb(h, 'proj-a')
      const bindParams = {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        botId: 'bot-b',
        kbId,
        expectedBankId: 'orca::bot::bot-b'
      }
      const unbindParams = { ...bindParams }
      const writesBefore = providerWrites(h).length
      const keysBefore = linkedKeysSnapshot(h)
      const pairedAgent: RpcCallerIdentity = {
        kind: 'paired-device',
        deviceId: 'device-a',
        agent: true
      }
      const attempts: {
        name: string
        caller: RpcCallerIdentity
        options: Record<string, unknown>
      }[] = [
        {
          name: 'paired device with desktop window fields',
          caller: DESKTOP_RPC_CALLER,
          options: { ...OWNER_CALL_OPTIONS, pairedDeviceId: 'device-1' }
        },
        {
          name: 'desktop caller without windowKey',
          caller: DESKTOP_RPC_CALLER,
          options: { clientKind: 'runtime' }
        },
        {
          name: 'desktop caller with mobile client kind',
          caller: DESKTOP_RPC_CALLER,
          options: { windowKey: 'main', clientKind: 'mobile' }
        },
        {
          name: 'plugin caller with desktop identity',
          caller: DESKTOP_RPC_CALLER,
          options: { ...OWNER_CALL_OPTIONS, plugin: { key: 'plug', name: 'Plug' } }
        },
        {
          name: 'teammate caller scope',
          caller: DESKTOP_RPC_CALLER,
          options: {
            ...OWNER_CALL_OPTIONS,
            callerScope: { kind: 'bot-share', botId: 'bot-a', accountId: 'acc' }
          }
        },
        {
          name: 'local CLI spoofing desktop window fields',
          caller: PRBOT_CALLER,
          options: OWNER_CALL_OPTIONS
        },
        { name: 'paired agent caller', caller: pairedAgent, options: OWNER_CALL_OPTIONS },
        {
          name: 'unauthorized local PRBot chat',
          caller: PRBOT_CALLER,
          options: { sessionId: CHAT_A }
        },
        {
          name: 'mobile caller scope',
          caller: DESKTOP_RPC_CALLER,
          options: { ...OWNER_CALL_OPTIONS, callerScope: { kind: 'mobile' } }
        }
      ]
      for (const attempt of attempts) {
        const bind = (await h.call(
          'memoryProviders.bindProjectKb',
          bindParams,
          attempt.caller,
          attempt.options
        )) as RpcResponse
        expect(bind.ok, attempt.name).toBe(false)
        const unbind = (await h.call(
          'memoryProviders.unbindProjectKb',
          unbindParams,
          attempt.caller,
          attempt.options
        )) as RpcResponse
        expect(unbind.ok, attempt.name).toBe(false)
      }
      expect(providerWrites(h).length).toBe(writesBefore)
      expect(linkedKeysSnapshot(h)).toBe(keysBefore)
      expect(h.fake.kbs.get(kbId)!.linked.size).toBe(0)
    } finally {
      await h.cleanup()
    }
  })

  it('validates provider, bot authorization, bank ownership and read-only permission before writes', async () => {
    const h = await setupHarness()
    try {
      const kbId = await createProjectKb(h, 'proj-a')
      const kbB = await createProjectKb(h, 'proj-b')
      const writesBefore = providerWrites(h).length
      const keysBefore = linkedKeysSnapshot(h)
      const callBind = (params: Record<string, unknown>) =>
        ownerCall(h)('memoryProviders.bindProjectKb', params)
      const base = {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        botId: 'bot-b',
        expectedBankId: 'orca::bot::bot-b'
      }

      const foreignKb = await callBind({ ...base, kbId: kbB })
      expect(foreignKb.ok).toBe(false)
      expect(errorMessage(foreignKb)).toContain('does not belong to project "proj-a"')

      const rw = await callBind({ ...base, kbId, permission: 'rw' })
      expect(rw.ok).toBe(false)
      expect(errorMessage(rw)).toContain('read-only')

      const missingKb = await callBind({ ...base, projectKey: 'proj-none', kbId: undefined })
      expect(missingKb.ok).toBe(false)
      expect(errorMessage(missingKb)).toContain('has no knowledge base')

      h.replaceBot('bot-b', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, providerId: 'ghost-mem' }
      }))
      const unknownProvider = await callBind({ ...base, providerId: 'ghost-mem', kbId })
      expect(unknownProvider.ok).toBe(false)
      expect(errorMessage(unknownProvider)).toContain('ghost-mem')
      h.replaceBot('bot-b', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, providerId: 'fake-mem' }
      }))

      const mixedIdentity = await callBind({ ...base, kbId, callerSessionId: CHAT_A })
      expect(mixedIdentity.ok).toBe(false)
      expect(errorMessage(mixedIdentity)).toContain('do not accept PRBot caller identity')

      const missingBot = await callBind({ ...base, botId: undefined, kbId })
      expect(missingBot.ok).toBe(false)
      expect(errorMessage(missingBot)).toContain('botId is required')

      h.replaceBot('bot-b', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, providerId: 'legacy-mem' }
      }))
      const wrongProvider = await callBind({ ...base, kbId })
      expect(wrongProvider.ok).toBe(false)
      expect(errorMessage(wrongProvider)).toContain('configured for memory provider')

      h.replaceBot('bot-b', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, providerId: 'fake-mem', on: false }
      }))
      const externalOff = await callBind({ ...base, kbId })
      expect(externalOff.ok).toBe(false)
      expect(errorMessage(externalOff)).toContain('is not authorized for memory provider')

      expect(providerWrites(h).length).toBe(writesBefore)
      expect(linkedKeysSnapshot(h)).toBe(keysBefore)

      h.replaceBot('bot-b', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, providerId: 'fake-mem', on: true }
      }))
      expect(
        await ownerCall(h)('memoryProviders.setEnabled', { providerId: 'fake-mem', enabled: false })
      ).toMatchObject({ ok: true })
      const disabled = await callBind({ ...base, kbId })
      expect(disabled).toMatchObject({
        ok: true,
        result: { supported: false, bound: false, degradedReason: 'provider_disabled' }
      })
      expect(providerWrites(h).length).toBe(writesBefore)
    } finally {
      await h.cleanup()
    }
  })

  it('rejects stale bot state and deleted knowledge bases observed during the provider call', async () => {
    const h = await setupHarness()
    try {
      const kbId = await createProjectKb(h, 'proj-a')
      const shared = h.fake.provider.sharedKnowledge!
      const originalLink = shared.linkBotToProjectKB!
      try {
        shared.linkBotToProjectKB = async (input) => {
          h.replaceBot('bot-b', (bot) => ({
            ...bot,
            externalMemory: { ...bot.externalMemory!, botConfig: { changed: '1' } }
          }))
          return originalLink(input)
        }
        const stale = await ownerCall(h)('memoryProviders.bindProjectKb', {
          providerId: 'fake-mem',
          projectKey: 'proj-a',
          botId: 'bot-b',
          kbId,
          expectedBankId: 'orca::bot::bot-b'
        })
        expect(stale.ok).toBe(false)
        expect(errorMessage(stale)).toContain('changed during the operation')
        expect(h.bots[1]!.externalMemory?.linkedProjectKeys ?? []).not.toContain('proj-a')
      } finally {
        shared.linkBotToProjectKB = originalLink
      }

      h.replaceBot('bot-b', (bot) => ({
        ...bot,
        externalMemory: { ...bot.externalMemory!, botConfig: {} }
      }))
      try {
        shared.linkBotToProjectKB = async (input) => {
          const result = await originalLink(input)
          h.fake.kbs.delete(kbId)
          return result
        }
        const deletedKb = await ownerCall(h)('memoryProviders.bindProjectKb', {
          providerId: 'fake-mem',
          projectKey: 'proj-a',
          botId: 'bot-b',
          kbId,
          expectedBankId: 'orca::bot::bot-b'
        })
        expect(deletedKb.ok).toBe(false)
        expect(errorMessage(deletedKb)).toContain('does not belong to project "proj-a"')
        expect(h.bots[1]!.externalMemory?.linkedProjectKeys ?? []).not.toContain('proj-a')
      } finally {
        shared.linkBotToProjectKB = originalLink
      }
    } finally {
      await h.cleanup()
    }
  })

  it('keeps the trusted local PRBot bind/unbind path working without falling back to owner', async () => {
    const h = await setupHarness()
    try {
      const kbId = await createProjectKb(h, 'proj-a')
      expect(
        await h.call(
          'memoryProviders.grantPrBotProject',
          { botId: 'bot-a', projectKey: 'proj-a' },
          DESKTOP_RPC_CALLER
        )
      ).toMatchObject({ ok: true })
      const asA = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_A }) as Promise<RpcResponse>
      const asB = (method: string, params: Record<string, unknown>) =>
        h.call(method, params, PRBOT_CALLER, { sessionId: CHAT_B }) as Promise<RpcResponse>

      const bound = await asA('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        botId: 'bot-a'
      })
      expect(bound).toMatchObject({
        ok: true,
        result: { supported: true, bound: true, botId: 'bot-a', projectKey: 'proj-a' }
      })
      expect(h.fake.kbs.get(kbId)!.linked.get('bot-a')).toBe('ro')

      const unbound = await asA('memoryProviders.unbindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        botId: 'bot-a'
      })
      expect(unbound).toMatchObject({
        ok: true,
        result: { supported: true, unlinked: true, botId: 'bot-a', projectKey: 'proj-a' }
      })
      expect(h.fake.kbs.get(kbId)!.linked.has('bot-a')).toBe(false)

      const writesBefore = providerWrites(h).length
      const unauthorized = await asB('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-b',
        botId: 'bot-b'
      })
      expect(unauthorized.ok).toBe(false)
      expect(errorMessage(unauthorized)).toContain('is not an authorized PRBot')

      const crossProject = await asA('memoryProviders.bindProjectKb', {
        providerId: 'fake-mem',
        projectKey: 'proj-a',
        botId: 'bot-b'
      })
      expect(crossProject.ok).toBe(false)
      expect(errorMessage(crossProject)).toContain('does not belong to project "proj-a"')
      expect(providerWrites(h).length).toBe(writesBefore)
    } finally {
      await h.cleanup()
    }
  })
})
