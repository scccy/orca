import { stubBots } from '../../../../component-fixtures/fixture-bots'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { Bot } from '../../../../../../shared/bot-types'
import type { PublicMemoryProviderInfo } from '../../../../../../shared/memory-providers'
import { makeBot, makeKb, makeProvider } from './memory-v2-test-fixtures'
import { createFakeV2Server, makeTakeoverStatus, type V2FakeState } from './memory-v2-test-server'

export function memoryBot(
  id: string,
  name: string,
  extra: Partial<Bot> & { bankId?: string; mode?: 'auto' | 'manual' | 'deep' }
): Bot {
  const { bankId, mode, ...rest } = extra
  const base = makeBot({
    id,
    name,
    chatSessionId: `chat-${id}`,
    nativeMemory: { on: id === 'bot-alpha' || id === 'bot-delta' },
    ...rest
  })
  if (!bankId && !rest.externalMemory && id !== 'bot-delta') {
    return base
  }
  return {
    ...base,
    externalMemory:
      rest.externalMemory ??
      (bankId
        ? {
            on: true,
            providerId: 'acme-mem',
            autoInjectMode: mode ?? 'auto',
            botConfig: { bank_id: bankId }
          }
        : { on: false, providerId: null })
  }
}

export const BOTS: Bot[] = [
  memoryBot('bot-alpha', 'Alpha', { bankId: 'bank-alpha' }),
  memoryBot('bot-beta', 'Beta', { bankId: 'bank-beta', mode: 'deep' }),
  memoryBot('bot-gamma', 'Gamma', { bankId: 'bank-gamma', mode: 'manual' }),
  memoryBot('bot-delta', 'Delta', { nativeMemory: { on: true } }),
  memoryBot('bot-epsilon', 'Epsilon', { bankId: 'bank-shared' }),
  memoryBot('bot-zeta', 'Zeta', { bankId: 'bank-shared' }),
  memoryBot('bot-eta', 'Eta', { bankId: 'bank-eta' })
]

const READY_BOTS = ['bot-alpha', 'bot-beta', 'bot-epsilon', 'bot-zeta', 'bot-eta']

export const SECRETS: Record<string, Record<string, boolean>> = {
  'bot-alpha': { bot_key: true },
  'bot-beta': { bot_key: true },
  'bot-gamma': { bot_key: false },
  'bot-epsilon': { bot_key: true },
  'bot-zeta': { bot_key: true },
  'bot-eta': { bot_key: true }
}

export function takeoverFor(ready: readonly string[]) {
  return makeTakeoverStatus({
    active: false,
    canEnable: false,
    bots: BOTS.map((bot) => ({
      botId: bot.id,
      botName: bot.name,
      providerId: 'acme-mem',
      providerName: 'Acme Memory',
      ready: ready.includes(bot.id),
      blockers: ready.includes(bot.id) ? [] : ['missing_bot_secret:bot_key'],
      migration: 'none' as const
    }))
  })
}

export function secondProvider(): PublicMemoryProviderInfo {
  return makeProvider({
    descriptor: {
      ...makeProvider().descriptor,
      id: 'beta-mem',
      pluginId: 'beta.memory',
      name: 'Beta Memory',
      version: '0.9.0',
      summary: 'Secondary external memory backend',
      capabilities: {
        autoInject: true,
        autoRetain: true,
        sharedKnowledgeBase: false,
        autoProvisionBotKey: true
      }
    },
    enabled: false,
    workerState: 'inactive',
    pluginKey: null
  })
}

export function baseState(overrides: Partial<V2FakeState> = {}): V2FakeState {
  return {
    providers: [makeProvider(), secondProvider()],
    projectKbs: [
      makeKb({
        projectKey: 'orca-ui',
        name: 'Orca UI',
        kbId: 'kb:proj:orca-ui',
        linkedBotIds: ['bot-alpha', 'bot-epsilon', 'bot-zeta'],
        docCount: 12,
        lastSyncedAt: new Date(Date.now() - 3600_000).toISOString()
      }),
      makeKb({
        projectKey: 'docs-site',
        name: 'Docs Site',
        kbId: 'kb:proj:docs-site',
        linkedBotIds: ['bot-beta'],
        docCount: 4,
        lastSyncedAt: new Date(Date.now() - 86_400_000).toISOString()
      }),
      makeKb({
        projectKey: 'empty-proj',
        name: 'Empty Project',
        kbId: 'kb:proj:empty-proj',
        linkedBotIds: []
      }),
      makeKb({
        projectKey: 'unavailable-proj',
        name: 'Pending Bot Project',
        kbId: 'kb:proj:unavailable-proj',
        linkedBotIds: ['bot-gamma'],
        docCount: 2
      })
    ],
    prBots: [
      {
        botId: 'bot-alpha',
        projectKey: 'orca-ui',
        botName: 'Alpha',
        projectName: 'Orca UI',
        grantedAt: 1000
      },
      {
        botId: 'bot-beta',
        projectKey: 'docs-site',
        botName: 'Beta',
        projectName: 'Docs Site',
        grantedAt: 1000
      }
    ],
    delegation: { delegateBotId: 'bot-alpha' },
    takeover: takeoverFor(READY_BOTS),
    botSecretsByBot: SECRETS,
    failures: {},
    calls: [],
    ...overrides
  }
}

export function setupV2(
  state: Partial<V2FakeState>,
  bots: Bot[] = BOTS,
  language?: 'en' | 'zh'
): void {
  if (language) {
    useAppStore.setState(
      (storeState) =>
        ({ settings: { ...storeState.settings, uiLanguage: language } }) as Partial<AppState>
    )
  }
  stubBots(bots, undefined, { results: { 'bots.groups.list': { groups: [] } } })
  const server = createFakeV2Server(state)
  const runtime = window.api.runtime as {
    call: (input: { method: string; params?: unknown }) => Promise<unknown>
  }
  const previousCall = runtime.call.bind(runtime)
  Reflect.set(window.api, 'runtime', {
    ...(typeof window.api.runtime === 'object' ? window.api.runtime : {}),
    call: async (input: { method: string; params?: unknown }) => {
      if (input.method.startsWith('memoryProviders.')) {
        try {
          const result = await server.invoke(
            null,
            input.method,
            input.params as Record<string, unknown>
          )
          return { ok: true, result }
        } catch (error) {
          return {
            ok: false,
            error: {
              code: 'runtime_error',
              message: error instanceof Error ? error.message : String(error)
            }
          }
        }
      }
      return previousCall(input)
    }
  })
}

export async function waitFor<T>(find: () => T | null | undefined, timeout = 5000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = find()
    if (value) {
      return value
    }
    if (Date.now() - started > timeout) {
      throw new Error('Fixture interact timed out')
    }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
}

export function byTestId<T extends HTMLElement = HTMLElement>(doc: Document, id: string): T | null {
  return doc.querySelector<T>(`[data-testid="${id}"]`)
}

export async function clickTestId(frame: HTMLElement, id: string): Promise<void> {
  const doc = frame.ownerDocument
  const element = await waitFor(() => byTestId(doc, id))
  element.click()
}

export async function clickBotRow(frame: HTMLElement, name: string): Promise<void> {
  const doc = frame.ownerDocument
  const element = await waitFor(() =>
    [...doc.querySelectorAll<HTMLElement>('[role="button"]')].find((node) =>
      node.textContent?.includes(name)
    )
  )
  element.click()
}

export const EMPTY_STATE: Partial<V2FakeState> = {
  projectKbs: [],
  prBots: [],
  delegation: { delegateBotId: null },
  takeover: takeoverFor(READY_BOTS)
}
