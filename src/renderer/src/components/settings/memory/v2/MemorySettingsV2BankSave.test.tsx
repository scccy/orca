// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../../shared/bot-types'
import { LOCAL_TARGET, makeBot, makeKb, makeProvider } from './memory-v2-test-fixtures'
import { createFakeV2Server, WRITE_METHODS, type V2FakeState } from './memory-v2-test-server'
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
  toastError: vi.fn()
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
    error: (...args: unknown[]) => mocks.toastError(...args)
  }
}))

function writeCalls(server: ReturnType<typeof createFakeV2Server>) {
  return server.state.calls.filter((call) => WRITE_METHODS.has(call.method))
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

function renderPane(server: ReturnType<typeof createFakeV2Server>, bots: Bot[]): void {
  server.state.botBankIds ??= Object.fromEntries(
    bots.map((bot) => {
      const configured = bot.externalMemory?.botConfig?.bank_id
      const bankId =
        typeof configured === 'string' && configured.trim()
          ? configured.trim()
          : `orca::bot::${bot.id}`
      return [bot.id, bankId]
    })
  )
  mocks.callRuntimeRpcMock.mockImplementation(
    (target: unknown, method: string, params?: Record<string, unknown>) =>
      server.invoke(target, method, params)
  )
  mocks.hostBotsRef.current = bots
  render(<MemorySettingsV2Pane target={LOCAL_TARGET} />)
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

const secretsFor = (ids: string[]): Record<string, Record<string, boolean>> =>
  Object.fromEntries(ids.map((id) => [id, { bot_key: true }]))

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
  mocks.hostBotsRef.current = []
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
})

describe('Project knowledge V2 real bank link saves', () => {
  it('saves links from the desktop owner without a PRBot, reads back, and continues to designate a manager', async () => {
    const bots = [
      readyBot('bot-alpha', 'Alpha', 'bank-a'),
      readyBot('bot-beta', 'Beta', 'bank-b'),
      readyBot('bot-gamma', 'Gamma', 'bank-c')
    ]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: secretsFor(['bot-alpha', 'bot-beta', 'bot-gamma']),
        projectKbs: [
          makeKb({
            projectKey: 'orca-ui',
            kbId: 'kb:proj:orca-ui',
            name: 'Orca UI',
            linkedBotIds: []
          })
        ]
      })
    )
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-primary-orca-ui'))
    expect(await screen.findByText('Link bot memory banks')).toBeTruthy()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'bank-a' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'bank-b' }))
    expect(screen.getByTestId('v2-bank-picked-count').textContent).toContain('2')
    const save = screen.getByTestId('v2-bank-save') as HTMLButtonElement
    expect(save.disabled).toBe(false)
    fireEvent.click(save)

    expect(await screen.findByText('Designate manager PRBot')).toBeTruthy()
    const binds = writeCalls(server).filter(
      (call) => call.method === 'memoryProviders.bindProjectKb'
    )
    expect(binds.map((call) => call.params)).toEqual([
      {
        providerId: 'acme-mem',
        projectKey: 'orca-ui',
        kbId: 'kb:proj:orca-ui',
        botId: 'bot-alpha',
        permission: 'ro',
        expectedBankId: 'bank-a'
      },
      {
        providerId: 'acme-mem',
        projectKey: 'orca-ui',
        kbId: 'kb:proj:orca-ui',
        botId: 'bot-beta',
        permission: 'ro',
        expectedBankId: 'bank-b'
      }
    ])
    expect(server.state.projectKbs[0].linkedBotIds).toEqual(['bot-alpha', 'bot-beta'])
    expect(server.state.prBots).toEqual([])
    const lastBindIndex = server.state.calls.findLastIndex(
      (call) => call.method === 'memoryProviders.bindProjectKb'
    )
    expect(
      server.state.calls
        .slice(lastBindIndex)
        .some((call) => call.method === 'memoryProviders.listProjectKbs')
    ).toBe(true)
    expect(mocks.toastSuccess).toHaveBeenCalled()

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Beta' }))
    fireEvent.click(screen.getByTestId('v2-manager-save'))
    await waitFor(() => {
      expect(server.state.prBots.some((entry) => entry.botId === 'bot-beta')).toBe(true)
    })
    expect(server.state.prBots.every((entry) => entry.projectKey === 'orca-ui')).toBe(true)

    const card = await screen.findByTestId('v2-project-card-orca-ui')
    expect(within(card).getByText('Bot memory banks · 2')).toBeTruthy()
    expect(within(card).getByText('Alpha、Beta')).toBeTruthy()
    expect(within(card).getAllByText(/Beta/).length).toBeGreaterThanOrEqual(2)
  })

  it('edits links without changing manager authorization', async () => {
    const bots = [readyBot('bot-alpha', 'Alpha', 'bank-a'), readyBot('bot-beta', 'Beta', 'bank-b')]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: secretsFor(['bot-alpha', 'bot-beta']),
        projectKbs: [
          makeKb({
            projectKey: 'orca-ui',
            kbId: 'kb:proj:orca-ui',
            name: 'Orca UI',
            linkedBotIds: ['bot-alpha']
          })
        ],
        prBots: [{ botId: 'bot-alpha', projectKey: 'orca-ui', grantedAt: 1000 }]
      })
    )
    renderPane(server, bots)

    const card = await screen.findByTestId('v2-project-card-orca-ui')
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    expect(await screen.findByText('Link bot memory banks')).toBeTruthy()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'bank-b' }))
    fireEvent.click(screen.getByTestId('v2-bank-save'))

    await waitFor(() => {
      expect(server.state.projectKbs[0].linkedBotIds).toEqual(['bot-alpha', 'bot-beta'])
    })
    await waitFor(() => {
      expect(screen.queryByText('Link bot memory banks')).toBeNull()
    })
    expect(server.state.prBots).toEqual([
      { botId: 'bot-alpha', projectKey: 'orca-ui', grantedAt: 1000 }
    ])
    const methods = writeCalls(server).map((call) => call.method)
    expect(methods).toContain('memoryProviders.bindProjectKb')
    expect(methods).not.toContain('memoryProviders.revokePrBotProject')
    expect(methods).not.toContain('memoryProviders.grantPrBotProject')
  })

  it('confirms unlink-all with manager impact, revokes managers and links, and keeps the knowledge base', async () => {
    const bots = [readyBot('bot-alpha', 'Alpha', 'bank-a'), readyBot('bot-beta', 'Beta', 'bank-b')]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: secretsFor(['bot-alpha', 'bot-beta']),
        projectKbs: [
          makeKb({
            projectKey: 'orca-ui',
            kbId: 'kb:proj:orca-ui',
            name: 'Orca UI',
            linkedBotIds: ['bot-alpha', 'bot-beta']
          })
        ],
        prBots: [{ botId: 'bot-alpha', projectKey: 'orca-ui', grantedAt: 1000 }]
      })
    )
    renderPane(server, bots)

    const card = await screen.findByTestId('v2-project-card-orca-ui')
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    expect(await screen.findByText('Link bot memory banks')).toBeTruthy()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'bank-a' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'bank-b' }))
    expect(screen.getByTestId('v2-bank-picked-count').textContent).toContain('0')
    const unlink = screen.getByTestId('v2-bank-save') as HTMLButtonElement
    expect(unlink.disabled).toBe(false)
    fireEvent.click(unlink)

    expect(await screen.findByText('Unlink all memory-bank associations?')).toBeTruthy()
    expect(
      screen.getByText(
        /revokes manager authorization for Alpha; the shared knowledge base itself is kept/
      )
    ).toBeTruthy()
    expect(writeCalls(server)).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Link bot memory banks')).toBeTruthy()
    expect(writeCalls(server)).toHaveLength(0)

    fireEvent.click(screen.getByTestId('v2-bank-save'))
    fireEvent.click(await screen.findByTestId('v2-bank-unlink-confirm'))
    await waitFor(() => {
      expect(server.state.projectKbs[0].linkedBotIds).toEqual([])
    })
    await waitFor(() => {
      expect(server.state.prBots).toEqual([])
    })
    expect(server.state.projectKbs).toHaveLength(1)
    const methods = writeCalls(server).map((call) => call.method)
    expect(methods.filter((method) => method === 'memoryProviders.unbindProjectKb')).toHaveLength(2)
    expect(methods).toContain('memoryProviders.revokePrBotProject')
    expect(methods).not.toContain('memoryProviders.deleteProjectKb')
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })

  it('reads back after a partial bind failure and retries only the remaining links', async () => {
    const bots = [
      readyBot('bot-alpha', 'Alpha', 'bank-a'),
      readyBot('bot-beta', 'Beta', 'bank-b'),
      readyBot('bot-gamma', 'Gamma', 'bank-c')
    ]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: secretsFor(['bot-alpha', 'bot-beta', 'bot-gamma']),
        projectKbs: [
          makeKb({
            projectKey: 'orca-ui',
            kbId: 'kb:proj:orca-ui',
            name: 'Orca UI',
            linkedBotIds: []
          })
        ],
        failuresByKey: { 'memoryProviders.bindProjectKb:bot-beta': 'Beta link failed' }
      })
    )
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-primary-orca-ui'))
    expect(await screen.findByText('Link bot memory banks')).toBeTruthy()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'bank-a' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'bank-b' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'bank-c' }))
    fireEvent.click(screen.getByTestId('v2-bank-save'))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Beta link failed')
    expect(alert.textContent).toContain('did not succeed')
    expect(screen.getByText('Link bot memory banks')).toBeTruthy()
    expect(screen.queryByText('Designate manager PRBot')).toBeNull()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalled()
    expect(server.state.projectKbs[0].linkedBotIds).toEqual(['bot-alpha', 'bot-gamma'])

    const firstBetaBind = server.state.calls.findIndex(
      (call) => call.method === 'memoryProviders.bindProjectKb' && call.params.botId === 'bot-beta'
    )
    expect(firstBetaBind).toBeGreaterThanOrEqual(0)
    delete server.state.failuresByKey!['memoryProviders.bindProjectKb:bot-beta']
    fireEvent.click(screen.getByTestId('v2-bank-save'))

    expect(await screen.findByText('Designate manager PRBot')).toBeTruthy()
    expect(server.state.projectKbs[0].linkedBotIds).toEqual(['bot-alpha', 'bot-gamma', 'bot-beta'])
    const binds = writeCalls(server).filter(
      (call) => call.method === 'memoryProviders.bindProjectKb'
    )
    expect(binds.filter((call) => call.params.botId === 'bot-beta')).toHaveLength(2)
    expect(binds.filter((call) => call.params.botId === 'bot-alpha')).toHaveLength(1)
    expect(binds.filter((call) => call.params.botId === 'bot-gamma')).toHaveLength(1)
    const secondBetaBind = server.state.calls.findLastIndex(
      (call) => call.method === 'memoryProviders.bindProjectKb' && call.params.botId === 'bot-beta'
    )
    expect(
      server.state.calls
        .slice(firstBetaBind, secondBetaBind)
        .some((call) => call.method === 'memoryProviders.listProjectKbs')
    ).toBe(true)
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })

  it('shows a server refusal without reporting success or advancing to the next step', async () => {
    const bots = [readyBot('bot-alpha', 'Alpha', 'bank-a')]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: secretsFor(['bot-alpha']),
        projectKbs: [
          makeKb({
            projectKey: 'orca-ui',
            kbId: 'kb:proj:orca-ui',
            name: 'Orca UI',
            linkedBotIds: []
          })
        ],
        failures: {
          'memoryProviders.bindProjectKb':
            'Only the local desktop owner can manage project knowledge base links from memory settings'
        }
      })
    )
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-primary-orca-ui'))
    fireEvent.click(await screen.findByRole('checkbox', { name: 'bank-a' }))
    fireEvent.click(screen.getByTestId('v2-bank-save'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Only the local desktop owner')
    expect(screen.getByText('Link bot memory banks')).toBeTruthy()
    expect(screen.queryByText('Designate manager PRBot')).toBeNull()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(server.state.projectKbs[0].linkedBotIds).toEqual([])
  })

  it('writes a shared bank once across pages and refreshes every bot using that bank', async () => {
    const bots = [
      readyBot('bot-alpha', 'Alpha', 'bank-a'),
      readyBot('bot-beta', 'Beta', 'bank-b'),
      readyBot('bot-gamma', 'Gamma', 'bank-c'),
      readyBot('bot-delta', 'Delta', 'bank-d'),
      readyBot('bot-epsilon', 'Epsilon', 'bank-shared'),
      readyBot('bot-zeta', 'Zeta', 'bank-shared')
    ]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: secretsFor(bots.map((bot) => bot.id)),
        projectKbs: [
          makeKb({
            projectKey: 'orca-ui',
            kbId: 'kb:proj:orca-ui',
            name: 'Orca UI',
            linkedBotIds: []
          })
        ]
      })
    )
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-primary-orca-ui'))
    expect(await screen.findByText('Link bot memory banks')).toBeTruthy()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'bank-a' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    fireEvent.click(await screen.findByRole('checkbox', { name: 'bank-shared' }))
    fireEvent.click(screen.getByTestId('v2-bank-save'))

    expect(await screen.findByText('Designate manager PRBot')).toBeTruthy()
    const binds = writeCalls(server).filter(
      (call) => call.method === 'memoryProviders.bindProjectKb'
    )
    expect(binds).toHaveLength(2)
    expect(binds.map((call) => [call.params.botId, call.params.expectedBankId])).toEqual([
      ['bot-alpha', 'bank-a'],
      ['bot-epsilon', 'bank-shared']
    ])
    expect(server.state.projectKbs[0].linkedBotIds).toEqual([
      'bot-alpha',
      'bot-epsilon',
      'bot-zeta'
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Continue later' }))
    const card = await screen.findByTestId('v2-project-card-orca-ui')
    expect(within(card).getByText('Bot memory banks · 2')).toBeTruthy()
    expect(within(card).getByText('Alpha、Epsilon、Zeta')).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Next page' }))
    fireEvent.click(await screen.findByRole('checkbox', { name: 'bank-shared' }))
    fireEvent.click(screen.getByTestId('v2-bank-save'))

    expect(await screen.findByText('Designate manager PRBot')).toBeTruthy()
    const unbinds = writeCalls(server).filter(
      (call) => call.method === 'memoryProviders.unbindProjectKb'
    )
    expect(unbinds).toHaveLength(1)
    expect(unbinds[0].params).toMatchObject({
      providerId: 'acme-mem',
      projectKey: 'orca-ui',
      kbId: 'kb:proj:orca-ui',
      botId: 'bot-epsilon',
      expectedBankId: 'bank-shared'
    })
    expect(server.state.projectKbs[0].linkedBotIds).toEqual(['bot-alpha'])
    expect(
      writeCalls(server).filter((call) => call.method === 'memoryProviders.bindProjectKb')
    ).toHaveLength(2)
  })

  it('never reports success or advances when readback fails, and can retry safely', async () => {
    const bots = [readyBot('bot-alpha', 'Alpha', 'bank-a')]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: secretsFor(['bot-alpha']),
        projectKbs: [
          makeKb({
            projectKey: 'orca-ui',
            kbId: 'kb:proj:orca-ui',
            name: 'Orca UI',
            linkedBotIds: []
          })
        ]
      })
    )
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-primary-orca-ui'))
    fireEvent.click(await screen.findByRole('checkbox', { name: 'bank-a' }))
    server.state.failures['memoryProviders.listProjectKbs'] = 'Provider readback unavailable'
    mocks.toastSuccess.mockClear()
    fireEvent.click(screen.getByTestId('v2-bank-save'))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Provider readback unavailable')
    expect(screen.getByText('Link bot memory banks')).toBeTruthy()
    expect(screen.queryByText('Designate manager PRBot')).toBeNull()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalled()

    delete server.state.failures['memoryProviders.listProjectKbs']
    mocks.toastError.mockClear()
    fireEvent.click(screen.getByTestId('v2-bank-save'))

    expect(await screen.findByText('Designate manager PRBot')).toBeTruthy()
    expect(server.state.projectKbs[0].linkedBotIds).toEqual(['bot-alpha'])
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })

  it('never reports success when readback does not match the selection and retries cleanly', async () => {
    const bots = [readyBot('bot-alpha', 'Alpha', 'bank-a')]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: secretsFor(['bot-alpha']),
        projectKbs: [
          makeKb({
            projectKey: 'orca-ui',
            kbId: 'kb:proj:orca-ui',
            name: 'Orca UI',
            linkedBotIds: []
          })
        ]
      })
    )
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-primary-orca-ui'))
    fireEvent.click(await screen.findByRole('checkbox', { name: 'bank-a' }))
    server.state.noopBind = true
    mocks.toastSuccess.mockClear()
    fireEvent.click(screen.getByTestId('v2-bank-save'))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('do not match your selection')
    expect(screen.getByText('Link bot memory banks')).toBeTruthy()
    expect(screen.queryByText('Designate manager PRBot')).toBeNull()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()

    server.state.noopBind = false
    fireEvent.click(screen.getByTestId('v2-bank-save'))

    expect(await screen.findByText('Designate manager PRBot')).toBeTruthy()
    expect(server.state.projectKbs[0].linkedBotIds).toEqual(['bot-alpha'])
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })
})
