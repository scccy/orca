// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../../shared/bot-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useAppStore } from '@/store'
import { LOCAL_TARGET, makeBot, makeKb, makeProvider } from './memory-v2-test-fixtures'
import { createFakeV2Server, type V2FakeState } from './memory-v2-test-server'
import { MemorySettingsV2Pane } from './MemorySettingsV2Pane'

const mocks = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn(),
  hostBotsRef: { current: [] as Bot[] },
  refreshBotHostMock: vi.fn(async () => {}),
  updateBotMock: vi.fn(async (bot: unknown, updates: object) => ({
    ...(bot as object),
    ...updates
  })),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastMessage: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => mocks.callRuntimeRpcMock(...args)
}))

vi.mock('@/lib/bot-catalog', () => ({
  useHostBots: () => mocks.hostBotsRef.current,
  refreshBotHost: () => mocks.refreshBotHostMock(),
  updateBot: (bot: unknown, updates: object) => mocks.updateBotMock(bot, updates)
}))

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
    message: (...args: unknown[]) => mocks.toastMessage(...args)
  }
}))

function makeRepo(id: string, displayName: string, path: string): Repo {
  return { id, path, displayName, badgeColor: '', addedAt: 1 }
}

function readyBot(id: string, name: string, bankId: string): Bot {
  return makeBot({
    id,
    name,
    externalMemory: {
      on: true,
      providerId: 'acme-mem',
      autoInjectMode: 'auto',
      botConfig: { bank_id: bankId }
    }
  })
}

function baseState(overrides: Partial<V2FakeState> = {}): V2FakeState {
  return {
    providers: [makeProvider()],
    projectKbs: [],
    prBots: [],
    delegation: { delegateBotId: null },
    takeover: { active: false, canEnable: false, blockers: [], bots: [] },
    botSecretsByBot: {},
    failures: {},
    calls: [],
    ...overrides
  }
}

function renderPane(server: ReturnType<typeof createFakeV2Server>, bots: Bot[]): void {
  mocks.callRuntimeRpcMock.mockImplementation(
    (target: unknown, method: string, params?: Record<string, unknown>) =>
      server.invoke(target, method, params)
  )
  mocks.hostBotsRef.current = bots
  render(<MemorySettingsV2Pane target={LOCAL_TARGET} />)
}

function syncCalls(server: ReturnType<typeof createFakeV2Server>) {
  return server.state.calls.filter((call) => call.method === 'memoryProviders.syncProjectKb')
}

async function chooseOption(triggerId: string, optionName: string): Promise<void> {
  const trigger = document.getElementById(triggerId)
  expect(trigger).toBeTruthy()
  fireEvent.click(trigger!)
  fireEvent.click(await screen.findByRole('option', { name: optionName }))
}

beforeEach(() => {
  mocks.callRuntimeRpcMock.mockReset()
  mocks.refreshBotHostMock.mockReset()
  mocks.updateBotMock.mockReset()
  mocks.updateBotMock.mockImplementation(async (bot, updates) => ({
    ...(bot as object),
    ...updates
  }))
  mocks.toastSuccess.mockReset()
  mocks.toastError.mockReset()
  mocks.toastMessage.mockReset()
  mocks.hostBotsRef.current = []
  useAppStore.setState({ repos: [], settingsSearchQuery: '' })
})

afterEach(() => {
  cleanup()
  useAppStore.setState({ repos: [], settingsSearchQuery: '' })
})

describe('Project sync directory verification', () => {
  it('syncs only the explicitly chosen folder with the same display name', async () => {
    const bots = [readyBot('bot-alpha', 'Alpha', 'bank-a')]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: { 'bot-alpha': { bot_key: true } },
        projectKbs: [makeKb({ projectKey: 'hash-b', name: 'App', linkedBotIds: ['bot-alpha'] })],
        directoryKeys: { '/work/a/app': 'hash-a', '/work/b/app': 'hash-b' }
      })
    )
    useAppStore.setState({
      repos: [makeRepo('repo-a', 'App', '/work/a/app'), makeRepo('repo-b', 'App', '/work/b/app')]
    })
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-sync-hash-b'))
    expect(await screen.findByText('Sync project knowledge base')).toBeTruthy()
    fireEvent.click(document.getElementById('v2-sync-directory')!)
    expect(await screen.findByRole('option', { name: 'App · /work/a/app' })).toBeTruthy()
    fireEvent.click(screen.getByRole('option', { name: 'App · /work/b/app' }))
    fireEvent.click(screen.getByTestId('v2-sync-confirm'))

    await waitFor(() => {
      expect(syncCalls(server)).toHaveLength(1)
    })
    expect(syncCalls(server)[0]?.params).toEqual({
      providerId: 'acme-mem',
      projectKey: 'hash-b',
      projectName: 'App',
      directory: '/work/b/app'
    })
    await waitFor(() => {
      expect(mocks.toastSuccess).toHaveBeenCalled()
    })
  })

  it('rejects a mismatched folder for a custom-key KB without importing documents', async () => {
    const bots = [readyBot('bot-alpha', 'Alpha', 'bank-a')]
    const kb = makeKb({ projectKey: 'custom-key', name: 'Custom KB', linkedBotIds: [] })
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: { 'bot-alpha': { bot_key: true } },
        projectKbs: [kb],
        directoryKeys: { '/work/b/app': 'hash-b' }
      })
    )
    useAppStore.setState({ repos: [makeRepo('repo-b', 'App', '/work/b/app')] })
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-sync-custom-key'))
    await chooseOption('v2-sync-directory', 'App · /work/b/app')
    fireEvent.click(screen.getByTestId('v2-sync-confirm'))

    expect(
      await screen.findByText(/Directory does not belong to project "custom-key"/)
    ).toBeTruthy()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.toastMessage).not.toHaveBeenCalled()
    expect(server.state.projectKbs).toHaveLength(1)
    expect(server.state.projectKbs[0]?.lastSyncedAt).toBeUndefined()
    expect(syncCalls(server)[0]?.params).toMatchObject({
      projectKey: 'custom-key',
      directory: '/work/b/app'
    })
  })

  it('does not report success when no folder is confirmed for document import', async () => {
    const bots = [readyBot('bot-alpha', 'Alpha', 'bank-a')]
    const kb = makeKb({ projectKey: 'custom-key', name: 'Custom KB', linkedBotIds: [] })
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: { 'bot-alpha': { bot_key: true } },
        projectKbs: [kb]
      })
    )
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-sync-custom-key'))
    fireEvent.click(screen.getByTestId('v2-sync-confirm'))

    await waitFor(() => {
      expect(mocks.toastMessage).toHaveBeenCalled()
    })
    const params = syncCalls(server)[0]?.params ?? {}
    expect(params.projectKey).toBe('custom-key')
    expect('directory' in params).toBe(false)
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(server.state.projectKbs[0]?.lastSyncedAt).toBeUndefined()
  })

  it('creates from an existing project with the host directory identity and no guessed key', async () => {
    const bots = [readyBot('bot-alpha', 'Alpha', 'bank-a')]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: { 'bot-alpha': { bot_key: true } },
        directoryKeys: { '/work/a/app': 'hash-a', '/work/b/app': 'hash-b' }
      })
    )
    useAppStore.setState({
      repos: [makeRepo('repo-a', 'App', '/work/a/app'), makeRepo('repo-b', 'App', '/work/b/app')]
    })
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-create'))
    await chooseOption('v2-project-source', 'App · /work/b/app')
    expect((screen.getByLabelText('Project name') as HTMLInputElement).value).toBe('App')
    expect(screen.queryByText('Project Key')).toBeNull()
    fireEvent.click(screen.getByTestId('v2-project-create-submit'))

    await waitFor(() => {
      expect(syncCalls(server)).toHaveLength(1)
    })
    const params = syncCalls(server)[0]?.params ?? {}
    expect(params).toEqual({
      providerId: 'acme-mem',
      directory: '/work/b/app',
      projectName: 'App'
    })
    expect('projectKey' in params).toBe(false)
    await waitFor(() => {
      expect(server.state.projectKbs[0]?.projectKey).toBe('hash-b')
    })
    expect(server.state.projectKbs[0]?.name).toBe('App')
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })
})

describe('Settings search and readiness consistency', () => {
  it('keeps the V2 memory pane findable by settings search', async () => {
    const { getMemoryPaneSearchEntries } = await import('../memory-search')
    const { matchesSettingsSearch } = await import('../../search/settings-search')
    const entries = getMemoryPaneSearchEntries()
    expect(matchesSettingsSearch('knowledge base', entries)).toBe(true)
    expect(matchesSettingsSearch('PRBot project authorization', entries)).toBe(true)
    expect(matchesSettingsSearch('zzzz-no-match', entries)).toBe(false)

    const server = createFakeV2Server(baseState())
    renderPane(server, [])
    expect(await screen.findByTestId('v2-nav-projects')).toBeTruthy()
    expect(
      document.querySelector('[data-settings-row][data-settings-search-title="Memory"]')
    ).toBeTruthy()
  })

  it('shows only takeover requirements when not ready and keeps usage aligned with needs-auth', async () => {
    const bots = [readyBot('bot-alpha', 'Alpha', 'bank-a'), readyBot('bot-beta', 'Beta', 'bank-b')]
    const server = createFakeV2Server(
      baseState({
        takeover: {
          active: false,
          canEnable: false,
          blockers: [],
          bots: [
            {
              botId: 'bot-alpha',
              botName: 'Alpha',
              providerId: 'acme-mem',
              providerName: 'Acme Memory',
              ready: false,
              blockers: ['missing_bot_secret:bot_key'],
              migration: 'none'
            },
            {
              botId: 'bot-beta',
              botName: 'Beta',
              providerId: 'acme-mem',
              providerName: 'Acme Memory',
              ready: true,
              blockers: [],
              migration: 'none'
            }
          ]
        }
      })
    )
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-nav-bots'))
    expect(await screen.findByText('1 / 2')).toBeTruthy()
    expect(screen.getByText('Needs authorization')).toBeTruthy()
    expect(screen.getByText('Ready')).toBeTruthy()
    expect(screen.getAllByText('Acme Memory').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByTestId('v2-nav-global'))
    fireEvent.click(await screen.findByRole('button', { name: 'View takeover requirements' }))
    expect(await screen.findByText('Global takeover requirements')).toBeTruthy()
    expect(screen.getByText(/Missing bot secret: bot_key/)).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Enable takeover' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Connect not-ready bots' })).toBeTruthy()
  })
})
