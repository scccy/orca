import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { DESKTOP_RPC_CALLER } from '../callers/rpc-caller-identity'
import {
  CHAT_A,
  PRBOT_CALLER,
  cleanupPrBotTestResources,
  resetPrBotTestStore
} from './memory-providers-prbots-kb-fixtures'
import { setupHarness } from './memory-providers-prbots-kb-harness.test-fixture'

type Harness = Awaited<ReturnType<typeof setupHarness>>

beforeEach(() => {
  resetPrBotTestStore()
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await cleanupPrBotTestResources()
})

async function authorizeDelegatedAlpha(h: Harness): Promise<void> {
  const grant = await h.call(
    'memoryProviders.grantPrBotProject',
    { botId: 'bot-a', projectKey: 'proj-a' },
    DESKTOP_RPC_CALLER
  )
  expect(grant).toMatchObject({ ok: true })
  const delegation = await h.call(
    'memoryProviders.setDelegation',
    { delegateBotId: 'bot-a' },
    DESKTOP_RPC_CALLER
  )
  expect(delegation).toMatchObject({ ok: true })
}

function delegatedSync(h: Harness, projectKey: string, directory: string) {
  return h.call(
    'memoryProviders.syncProjectKb',
    {
      providerId: 'fake-mem',
      callerSessionId: CHAT_A,
      projectKey,
      directory,
      linkBot: true,
      botId: 'bot-a'
    },
    PRBOT_CALLER,
    { sessionId: CHAT_A }
  )
}

describe('legacy syncProjectKb trusted directory identity', () => {
  it('rejects delegated sync when projectKey overrides another project directory before any provider write', async () => {
    const h = await setupHarness()
    try {
      await authorizeDelegatedAlpha(h)
      const mismatch = await delegatedSync(h, 'proj-a', h.dirB)
      expect(mismatch.ok).toBe(false)
      expect(JSON.stringify(mismatch)).toContain('does not belong to project')
      expect(h.fake.calls.every((call) => call.method === 'listLinkedKBs')).toBe(true)
      expect(h.fake.kbs.size).toBe(0)
      expect(h.bots[0]!.externalMemory?.linkedProjectKeys ?? []).toEqual([])

      const unknownDir = await mkdtemp(join(tmpdir(), 'orca-sync-unknown-'))
      try {
        const unknown = await delegatedSync(h, 'proj-a', unknownDir)
        expect(unknown.ok).toBe(false)
        expect(JSON.stringify(unknown)).toContain('does not belong to project')
        expect(h.fake.calls.every((call) => call.method === 'listLinkedKBs')).toBe(true)
        expect(h.fake.kbs.size).toBe(0)
      } finally {
        await rm(unknownDir, { recursive: true, force: true })
      }

      const allowed = await delegatedSync(h, 'proj-a', h.dirA)
      expect(allowed).toMatchObject({ ok: true })
      expect(h.fake.calls.some((call) => call.method === 'ensureProjectKB')).toBe(true)
    } finally {
      await h.cleanup()
    }
  })

  it('rejects owner sync when projectKey and directory identify different projects', async () => {
    const h = await setupHarness()
    try {
      const mismatch = await h.call(
        'memoryProviders.syncProjectKb',
        {
          providerId: 'fake-mem',
          projectKey: 'proj-a',
          directory: h.dirB,
          linkBot: true,
          botId: 'bot-a'
        },
        DESKTOP_RPC_CALLER
      )
      expect(mismatch.ok).toBe(false)
      expect(JSON.stringify(mismatch)).toContain('does not belong to project')
      expect(h.fake.calls.every((call) => call.method === 'listLinkedKBs')).toBe(true)
      expect(h.fake.kbs.size).toBe(0)

      const ownerMismatch = await h.call(
        'memoryProviders.syncProjectKb',
        {
          providerId: 'fake-mem',
          projectKey: 'proj-a',
          directory: h.dirB,
          linkBot: true,
          botId: 'bot-b'
        },
        DESKTOP_RPC_CALLER
      )
      expect(ownerMismatch.ok).toBe(false)
      expect(JSON.stringify(ownerMismatch)).toContain('does not belong to project')
      expect(h.fake.calls.every((call) => call.method === 'listLinkedKBs')).toBe(true)
      expect(h.fake.kbs.size).toBe(0)

      const allowed = await h.call(
        'memoryProviders.syncProjectKb',
        {
          providerId: 'fake-mem',
          projectKey: 'proj-b',
          directory: h.dirB,
          linkBot: true,
          botId: 'bot-b'
        },
        DESKTOP_RPC_CALLER
      )
      expect(allowed).toMatchObject({ ok: true })
      expect(h.bots[1]!.externalMemory?.linkedProjectKeys ?? []).toEqual(['proj-b'])
    } finally {
      await h.cleanup()
    }
  })
})
