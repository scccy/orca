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
    takeover: {
      active: false,
      canEnable: false,
      blockers: [],
      bots: []
    },
    botSecretsByBot: {},
    failures: {},
    calls: [],
    ...overrides
  }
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
  mocks.hostBotsRef.current = []
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
})

describe('Project knowledge V2 flow', () => {
  it('validates project name and custom key, creates the KB via syncProjectKb, and resumes from the card', async () => {
    const server = createFakeV2Server(baseState())
    renderPane(server, [])

    fireEvent.click(await screen.findByTestId('v2-project-create'))
    expect(await screen.findByText('Create shared project knowledge base')).toBeTruthy()
    const nameInput = screen.getByLabelText('Project name')
    const keyInput = screen.getByLabelText('Project Key')
    const submit = screen.getByTestId('v2-project-create-submit') as HTMLButtonElement

    expect(submit.disabled).toBe(true)
    fireEvent.change(nameInput, { target: { value: 'bad name!' } })
    expect(await screen.findByText(/Name and ID may use/)).toBeTruthy()
    expect(submit.disabled).toBe(true)

    fireEvent.change(nameInput, { target: { value: 'orca-ui' } })
    fireEvent.change(keyInput, { target: { value: 'orca-ui-key' } })
    await waitFor(() => {
      expect(submit.disabled).toBe(false)
    })
    fireEvent.click(submit)

    await waitFor(() => {
      expect(
        writeCalls(server).some((call) => call.method === 'memoryProviders.syncProjectKb')
      ).toBe(true)
    })
    const syncCall = writeCalls(server).find(
      (call) => call.method === 'memoryProviders.syncProjectKb'
    )
    expect(syncCall?.params).toMatchObject({
      providerId: 'acme-mem',
      projectKey: 'orca-ui-key',
      projectName: 'orca-ui'
    })

    expect(await screen.findByText('Link bot memory banks')).toBeTruthy()
    const saveDisabled = (await screen.findByTestId('v2-bank-save')) as HTMLButtonElement
    expect(saveDisabled.disabled).toBe(true)
    expect(screen.queryByTestId('v2-bank-stage-notice')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Continue later' }))
    await waitFor(() => {
      expect(screen.queryByText('Link bot memory banks')).toBeNull()
    })
    expect(await screen.findByTestId('v2-project-card-orca-ui-key')).toBeTruthy()
    expect(screen.getByText('Needs memory banks')).toBeTruthy()

    fireEvent.click(screen.getByTestId('v2-project-primary-orca-ui-key'))
    expect(await screen.findByText('Link bot memory banks')).toBeTruthy()
  })

  it('rejects duplicate project names or IDs before creating anything', async () => {
    const server = createFakeV2Server(
      baseState({
        projectKbs: [makeKb({ projectKey: 'orca-ui', name: 'Orca UI', linkedBotIds: [] })]
      })
    )
    renderPane(server, [])

    await screen.findByTestId('v2-project-card-orca-ui')
    const createButton = screen.getByTestId('v2-project-create') as HTMLButtonElement
    await waitFor(() => {
      expect(createButton.disabled).toBe(false)
    })
    fireEvent.click(screen.getByTestId('v2-project-create'))
    fireEvent.change(await screen.findByLabelText('Project name'), {
      target: { value: 'orcas-ui' }
    })
    fireEvent.change(screen.getByLabelText('Project Key'), { target: { value: 'ORCA-UI' } })
    expect(await screen.findByText(/already exists/)).toBeTruthy()
    expect((screen.getByTestId('v2-project-create-submit') as HTMLButtonElement).disabled).toBe(
      true
    )

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => {
      expect(screen.queryByText('Create shared project knowledge base')).toBeNull()
    })
    expect(writeCalls(server)).toHaveLength(0)
  })

  it('keeps bank picks across pages and filters, dedupes shared banks, and never writes on cancel', async () => {
    const bots = [
      readyBot('bot-a', 'Alpha', 'bank-shared'),
      readyBot('bot-b', 'Beta', 'bank-shared'),
      readyBot('bot-c', 'Gamma', 'bank-c'),
      readyBot('bot-d', 'Delta', 'bank-d'),
      readyBot('bot-e', 'Epsilon', 'bank-e'),
      readyBot('bot-f', 'Zeta', 'bank-f'),
      makeBot({
        id: 'bot-off',
        name: 'Offline',
        externalMemory: { on: true, providerId: 'acme-mem', botConfig: { bank_id: 'bank-offline' } }
      })
    ]
    const kb = makeKb({
      projectKey: 'orca-ui',
      name: 'Orca UI',
      linkedBotIds: ['bot-a', 'bot-off']
    })
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: {
          'bot-a': { bot_key: true },
          'bot-b': { bot_key: true },
          'bot-c': { bot_key: true },
          'bot-d': { bot_key: true },
          'bot-e': { bot_key: true },
          'bot-f': { bot_key: true }
        },
        projectKbs: [kb]
      })
    )
    renderPane(server, bots)

    const card = await screen.findByTestId('v2-project-card-orca-ui')
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    expect(await screen.findByText('Link bot memory banks')).toBeTruthy()
    expect(await screen.findByText('Alpha、Beta')).toBeTruthy()
    expect(screen.getByTestId('v2-bank-picked-count').textContent).toContain('2')
    expect(screen.getByText('Shared bank')).toBeTruthy()
    expect(writeCalls(server)).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(await screen.findByRole('checkbox', { name: 'bank-offline' })).toBeTruthy()
    expect(await screen.findByText('Unavailable')).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'bank-f' })).not.toBeNull()
    const bankF = await screen.findByRole('checkbox', { name: 'bank-f' })
    fireEvent.click(bankF)
    expect(screen.getByTestId('v2-bank-picked-count').textContent).toContain('3')

    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }))
    expect(await screen.findByRole('checkbox', { name: 'bank-shared' })).toBeTruthy()
    expect(screen.getByTestId('v2-bank-picked-count').textContent).toContain('3')

    fireEvent.click(screen.getByRole('button', { name: 'Selected only' }))
    expect(await screen.findByRole('checkbox', { name: 'bank-shared' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'bank-f' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'bank-offline' })).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'bank-c' })).toBeNull()
    expect(screen.getByTestId('v2-bank-picked-count').textContent).toContain('3')

    fireEvent.click(screen.getByRole('button', { name: 'Selected only' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search bots or memory banks' }), {
      target: { value: 'zeta' }
    })
    expect(await screen.findByRole('checkbox', { name: 'bank-f' })).toBeTruthy()
    expect(screen.getByTestId('v2-bank-picked-count').textContent).toContain('3')

    const saveButton = screen.getByTestId('v2-bank-save') as HTMLButtonElement
    expect(saveButton.disabled).toBe(false)
    expect(writeCalls(server)).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => {
      expect(screen.queryByText('Link bot memory banks')).toBeNull()
    })
    expect(writeCalls(server)).toHaveLength(0)
    expect(server.state.projectKbs[0].linkedBotIds).toEqual(['bot-a', 'bot-off'])
    expect(server.state.prBots).toEqual([])

    fireEvent.click(
      within(await screen.findByTestId('v2-project-card-orca-ui')).getByRole('button', {
        name: 'Edit'
      })
    )
    expect(await screen.findByText('Link bot memory banks')).toBeTruthy()
    expect(screen.getByTestId('v2-bank-picked-count').textContent).toContain('2')
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(await screen.findByRole('checkbox', { name: 'bank-f' })).toBeTruthy()
    expect(
      (screen.getByRole('checkbox', { name: 'bank-f' }) as HTMLButtonElement).getAttribute(
        'aria-checked'
      )
    ).toBe('false')
    expect(
      (screen.getByRole('checkbox', { name: 'bank-offline' }) as HTMLButtonElement).getAttribute(
        'aria-checked'
      )
    ).toBe('true')
  })

  it('grants and revokes manager PRBots with confirmation, keeping links and blocking occupied bots', async () => {
    const bots = [
      readyBot('bot-alpha', 'Alpha', 'bank-a'),
      readyBot('bot-beta', 'Beta', 'bank-b'),
      readyBot('bot-gamma', 'Gamma', 'bank-g')
    ]
    const kb = makeKb({ projectKey: 'orca-ui', name: 'Orca UI', linkedBotIds: ['bot-alpha'] })
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: {
          'bot-alpha': { bot_key: true },
          'bot-beta': { bot_key: true },
          'bot-gamma': { bot_key: true }
        },
        projectKbs: [kb],
        prBots: [
          { botId: 'bot-alpha', projectKey: 'proj-other', projectName: 'Other', grantedAt: 1000 },
          { botId: 'bot-gamma', projectKey: 'orca-ui', grantedAt: 1000 }
        ]
      })
    )
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-manage-auth-orca-ui'))
    expect(await screen.findByText('Designate manager PRBot')).toBeTruthy()
    const occupied = screen.getByRole('checkbox', { name: 'Alpha' }) as HTMLInputElement
    expect(occupied.disabled).toBe(true)
    expect(screen.getByText('Manages "Other"')).toBeTruthy()
    expect(screen.getByText('Occupied')).toBeTruthy()
    expect(screen.getByText('Current manager')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Beta' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Gamma' }))
    fireEvent.click(screen.getByTestId('v2-manager-save'))

    expect(await screen.findByText('Change management authorization?')).toBeTruthy()
    expect(screen.getByText(/Linked memory banks can still read project knowledge/)).toBeTruthy()
    expect(writeCalls(server)).toHaveLength(0)
    fireEvent.click(screen.getByTestId('v2-manager-confirm-revoke'))

    await waitFor(() => {
      expect(server.state.prBots.some((entry) => entry.botId === 'bot-beta')).toBe(true)
    })
    expect(server.state.prBots.some((entry) => entry.botId === 'bot-gamma')).toBe(false)
    expect(server.state.projectKbs[0].linkedBotIds).toEqual(['bot-alpha'])
    expect(writeCalls(server).some((call) => call.method === 'memoryProviders.bindProjectKb')).toBe(
      false
    )
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })

  it('re-reads manager authorization after a partial failure without showing success', async () => {
    const bots = [readyBot('bot-beta', 'Beta', 'bank-b'), readyBot('bot-gamma', 'Gamma', 'bank-g')]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: {
          'bot-beta': { bot_key: true },
          'bot-gamma': { bot_key: true }
        },
        projectKbs: [
          makeKb({ projectKey: 'orca-ui', name: 'Orca UI', linkedBotIds: ['bot-beta'] })
        ],
        prBots: [{ botId: 'bot-gamma', projectKey: 'orca-ui', grantedAt: 1000 }],
        failures: { 'memoryProviders.revokePrBotProject': 'Revoke was refused' }
      })
    )
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-manage-auth-orca-ui'))
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Beta' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Gamma' }))
    fireEvent.click(screen.getByTestId('v2-manager-save'))
    fireEvent.click(await screen.findByTestId('v2-manager-confirm-revoke'))

    expect(await screen.findByText(/Revoke was refused/)).toBeTruthy()
    expect(server.state.prBots.some((entry) => entry.botId === 'bot-beta')).toBe(true)
    expect(server.state.prBots.some((entry) => entry.botId === 'bot-gamma')).toBe(true)
    const methods = writeCalls(server).map((call) => call.method)
    expect(methods).toContain('memoryProviders.grantPrBotProject')
    expect(methods).toContain('memoryProviders.revokePrBotProject')
    const lastGrantIndex = server.state.calls.findLastIndex(
      (call) => call.method === 'memoryProviders.grantPrBotProject'
    )
    expect(
      server.state.calls
        .slice(lastGrantIndex)
        .some((call) => call.method === 'memoryProviders.listPrBots')
    ).toBe(true)
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('rejects a stale occupied PRBot discovered at save time', async () => {
    const bots = [readyBot('bot-beta', 'Beta', 'bank-b')]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: { 'bot-beta': { bot_key: true } },
        projectKbs: [makeKb({ projectKey: 'orca-ui', name: 'Orca UI', linkedBotIds: ['bot-beta'] })]
      })
    )
    renderPane(server, bots)

    fireEvent.click(await screen.findByTestId('v2-project-primary-orca-ui'))
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Beta' }))
    server.state.prBots.push({
      botId: 'bot-beta',
      projectKey: 'proj-other',
      projectName: 'Other',
      grantedAt: 2000
    })
    fireEvent.click(screen.getByTestId('v2-manager-save'))

    expect(await screen.findByText(/already occupied/)).toBeTruthy()
    expect(
      writeCalls(server).some((call) => call.method === 'memoryProviders.grantPrBotProject')
    ).toBe(false)
    expect(await screen.findByText('Manages "Other"')).toBeTruthy()
  })

  it('shows live linked projects in the bot access-scope tab', async () => {
    const bot = readyBot('bot-alpha', 'Alpha', 'bank-a')
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: { 'bot-alpha': { bot_key: true } },
        projectKbs: [
          makeKb({ projectKey: 'orca-ui', name: 'Orca UI', linkedBotIds: ['bot-alpha'] })
        ]
      })
    )
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-bots'))
    fireEvent.click(await screen.findByRole('button', { name: /Alpha/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Access scopes' }))

    expect(await screen.findByText('L3 Shared project knowledge base')).toBeTruthy()
    expect(screen.getByText(/Orca UI · orca-ui/)).toBeTruthy()
    expect(screen.getByText('Read-only')).toBeTruthy()
    expect(screen.getByText(/Only Acme Memory permissions are shown here/)).toBeTruthy()
    expect(writeCalls(server)).toHaveLength(0)
  })
})
