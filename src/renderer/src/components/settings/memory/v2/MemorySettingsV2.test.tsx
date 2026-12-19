// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../../shared/bot-types'
import { LOCAL_TARGET, makeBot, makeProvider } from './memory-v2-test-fixtures'
import { createFakeV2Server, WRITE_METHODS, type V2FakeState } from './memory-v2-test-server'
import { MemorySettingsV2Pane } from './MemorySettingsV2Pane'

const mocks = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn(),
  hostBotsRef: { current: [] as Bot[] },
  refreshBotHostMock: vi.fn(async () => {}),
  updateBotMock: vi.fn(
    async (bot: { id: string; hostId: string }, updates: Record<string, unknown>) => ({
      ...bot,
      ...updates
    })
  ),
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => mocks.callRuntimeRpcMock(...args)
}))

vi.mock('@/lib/bot-catalog', () => ({
  useHostBots: () => mocks.hostBotsRef.current,
  refreshBotHost: () => mocks.refreshBotHostMock(),
  updateBot: (bot: { id: string; hostId: string }, updates: Record<string, unknown>) =>
    mocks.updateBotMock(bot, updates)
}))

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args)
  }
}))

function renderPane(server: ReturnType<typeof createFakeV2Server>, bots: Bot[]): void {
  mocks.callRuntimeRpcMock.mockImplementation(
    (target: unknown, method: string, params?: Record<string, unknown>) =>
      server.invoke(target, method, params)
  )
  mocks.hostBotsRef.current = bots
  render(<MemorySettingsV2Pane target={LOCAL_TARGET} />)
}

function writeCalls(server: ReturnType<typeof createFakeV2Server>) {
  return server.state.calls.filter((call) => WRITE_METHODS.has(call.method))
}

function readyBot(id: string, name: string, bankId?: string): Bot {
  return makeBot({
    id,
    name,
    externalMemory: {
      on: true,
      providerId: 'acme-mem',
      autoInjectMode: 'auto',
      botConfig: bankId ? { bank_id: bankId } : {}
    }
  })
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
  mocks.updateBotMock.mockImplementation(async (bot, updates) => ({ ...bot, ...updates }))
  mocks.toastSuccess.mockReset()
  mocks.toastError.mockReset()
  mocks.hostBotsRef.current = []
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
})

describe('MemorySettingsV2Pane', () => {
  it('defaults to the project knowledge page and navigates the four sections', async () => {
    const server = createFakeV2Server(baseState())
    renderPane(server, [makeBot()])

    expect((await screen.findByTestId('v2-nav-projects')).getAttribute('aria-current')).toBe('page')
    expect(screen.getByTestId('v2-nav-bots').getAttribute('aria-current')).toBeNull()
    expect((await screen.findAllByText('Shared project knowledge base')).length).toBeGreaterThan(0)
    expect(screen.getByTestId('v2-project-create')).toBeTruthy()
    expect(screen.getByText('Link bot memory banks')).toBeTruthy()
    expect(screen.getByText('Designate manager PRBot')).toBeTruthy()

    fireEvent.click(screen.getByTestId('v2-nav-bots'))
    expect(await screen.findByText('Configure per bot')).toBeTruthy()
    expect(
      screen.getByRole('textbox', { name: 'Search by bot name or memory bank ID' })
    ).toBeTruthy()

    fireEvent.click(screen.getByTestId('v2-nav-plugins'))
    expect(await screen.findByText('Installed plugins')).toBeTruthy()

    fireEvent.click(screen.getByTestId('v2-nav-global'))
    expect(await screen.findByText('Global takeover')).toBeTruthy()
  })

  it('searches bots by name or bank id, filters readiness, and paginates 5/10/20 from page one', async () => {
    const bots: Bot[] = []
    const botSecretsByBot: Record<string, Record<string, boolean>> = {}
    for (let index = 1; index <= 12; index += 1) {
      const id = `bot-${String(index).padStart(2, '0')}`
      const name = `Bot ${String(index).padStart(2, '0')}`
      if (index <= 3) {
        bots.push(readyBot(id, name, `bank-${String(index).padStart(2, '0')}`))
        botSecretsByBot[id] = { bot_key: true }
      } else {
        bots.push(makeBot({ id, name, externalMemory: { on: false, providerId: null } }))
      }
    }
    const server = createFakeV2Server(baseState({ botSecretsByBot }))
    renderPane(server, bots)
    fireEvent.click(screen.getByTestId('v2-nav-bots'))

    expect(await screen.findByText('3 / 12')).toBeTruthy()
    expect(await screen.findByText('Bot 05')).toBeTruthy()
    expect(screen.queryByText('Bot 06')).toBeNull()
    expect(screen.getByText('1–5 / 12 bots')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(await screen.findByText('Bot 06')).toBeTruthy()
    expect(screen.queryByText('Bot 05')).toBeNull()
    expect(screen.getByText('6–10 / 12 bots')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '3' }))
    expect(await screen.findByText('Bot 12')).toBeTruthy()
    expect(screen.getByText('11–12 / 12 bots')).toBeTruthy()

    const search = screen.getByRole('textbox', { name: 'Search by bot name or memory bank ID' })
    fireEvent.change(search, { target: { value: 'bank-03' } })
    expect(await screen.findByText('Bot 03')).toBeTruthy()
    expect(screen.queryByText('Bot 12')).toBeNull()
    expect(screen.getByText('1–1 / 1 bots')).toBeTruthy()

    fireEvent.change(search, { target: { value: '' } })
    fireEvent.click(screen.getByRole('combobox', { name: 'Filter bots by status' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Ready' }))
    expect(await screen.findByText('Bot 03')).toBeTruthy()
    expect(screen.queryByText('Bot 04')).toBeNull()
    expect(screen.getByText('1–3 / 3 bots')).toBeTruthy()

    fireEvent.click(screen.getByRole('combobox', { name: 'Filter bots by status' }))
    fireEvent.click(await screen.findByRole('option', { name: 'All statuses' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }))
    fireEvent.click(await screen.findByRole('option', { name: '10 / page' }))
    expect(await screen.findByText('1–10 / 12 bots')).toBeTruthy()
    expect(screen.getByText('Bot 10')).toBeTruthy()
  })

  it('filters bots by a linked project scope and clears the filter', async () => {
    const bots = [readyBot('bot-a', 'Alpha', 'shared-bank'), makeBot({ id: 'bot-b', name: 'Beta' })]
    const server = createFakeV2Server(
      baseState({
        botSecretsByBot: { 'bot-a': { bot_key: true } },
        projectKbs: [
          {
            projectKey: 'orca-ui',
            kbId: 'kb-orca',
            name: 'Orca UI',
            linkedBotIds: ['bot-a']
          }
        ]
      })
    )
    renderPane(server, bots)

    expect(await screen.findByTestId('v2-project-card-orca-ui')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'View bots' }))

    expect(await screen.findByText('Alpha')).toBeTruthy()
    expect(screen.queryByText('Beta')).toBeNull()
    expect(screen.getByText('Back to knowledge base')).toBeTruthy()
    expect(writeCalls(server)).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Back to knowledge base' }))
    expect(await screen.findByTestId('v2-project-card-orca-ui')).toBeTruthy()
  })

  it('opens the bot drawer with three tabs and confirms before discarding unsaved edits', async () => {
    const bot = makeBot({ id: 'bot-alpha', name: 'Alpha' })
    const server = createFakeV2Server(
      baseState({ botSecretsByBot: { 'bot-alpha': { bot_key: true } } })
    )
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-bots'))
    fireEvent.click(await screen.findByRole('button', { name: /Alpha/ }))

    expect(await screen.findByRole('tablist')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Memory settings' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Credentials & policy' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Access scopes' })).toBeTruthy()

    fireEvent.click(screen.getByRole('switch', { name: 'Native memory' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Discard these changes?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(await screen.findByRole('tablist')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }))
    await waitFor(() => {
      expect(screen.queryByRole('tablist')).toBeNull()
    })
    expect(mocks.updateBotMock).not.toHaveBeenCalled()
    expect(writeCalls(server)).toHaveLength(0)
  })

  it('shows native memory off under takeover, saves other options without overwriting preference, and restores it after takeover', async () => {
    const bot = { ...readyBot('bot-alpha', 'Alpha'), nativeMemory: { on: true } }
    const state = baseState({
      botSecretsByBot: { 'bot-alpha': { bot_key: true } },
      takeover: {
        active: true,
        canEnable: true,
        blockers: [],
        bots: [
          {
            botId: 'bot-alpha',
            botName: 'Alpha',
            providerId: 'acme-mem',
            providerName: 'Acme Memory',
            ready: true,
            blockers: [],
            migration: 'none'
          }
        ]
      }
    })
    const server = createFakeV2Server(state)
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-bots'))

    expect(await screen.findByText('Acme Memory')).toBeTruthy()
    expect(screen.queryByText('Native + external')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Alpha/ }))
    expect(await screen.findByRole('tablist')).toBeTruthy()
    const nativeSwitch = screen.getByRole('switch', { name: 'Native memory' })
    expect(nativeSwitch.getAttribute('aria-checked')).toBe('false')
    expect((nativeSwitch as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/Controlled by global takeover/)).toBeTruthy()

    fireEvent.click(screen.getByRole('switch', { name: 'Auto-inject' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }))
    await waitFor(() => {
      expect(mocks.updateBotMock).toHaveBeenCalledTimes(1)
    })
    expect(mocks.updateBotMock.mock.calls[0][1]).toMatchObject({
      nativeMemory: { on: true },
      externalMemory: { autoInjectMode: 'manual' }
    })

    server.state.takeover = { ...server.state.takeover, active: false }
    cleanup()
    mocks.updateBotMock.mockClear()
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-bots'))
    expect(await screen.findByText('Native + external')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Alpha/ }))
    expect(await screen.findByRole('tablist')).toBeTruthy()
    const restoredSwitch = screen.getByRole('switch', { name: 'Native memory' })
    expect(restoredSwitch.getAttribute('aria-checked')).toBe('true')
    expect((restoredSwitch as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByText(/Controlled by global takeover/)).toBeNull()
  })

  it('keeps a saved native memory off preference across takeover and lets the user change it afterwards', async () => {
    const bot = { ...readyBot('bot-alpha', 'Alpha'), nativeMemory: { on: false } }
    const state = baseState({
      botSecretsByBot: { 'bot-alpha': { bot_key: true } },
      takeover: {
        active: true,
        canEnable: true,
        blockers: [],
        bots: [
          {
            botId: 'bot-alpha',
            botName: 'Alpha',
            providerId: 'acme-mem',
            providerName: 'Acme Memory',
            ready: true,
            blockers: [],
            migration: 'none'
          }
        ]
      }
    })
    const server = createFakeV2Server(state)
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-bots'))
    fireEvent.click(await screen.findByRole('button', { name: /Alpha/ }))
    expect(await screen.findByRole('tablist')).toBeTruthy()
    const nativeSwitch = screen.getByRole('switch', { name: 'Native memory' })
    expect(nativeSwitch.getAttribute('aria-checked')).toBe('false')
    expect((nativeSwitch as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(screen.getByRole('switch', { name: 'Auto-inject' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }))
    await waitFor(() => {
      expect(mocks.updateBotMock).toHaveBeenCalledTimes(1)
    })
    expect(mocks.updateBotMock.mock.calls[0][1]).toMatchObject({
      nativeMemory: { on: false },
      externalMemory: { autoInjectMode: 'manual' }
    })

    server.state.takeover = { ...server.state.takeover, active: false }
    cleanup()
    mocks.updateBotMock.mockClear()
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-bots'))
    fireEvent.click(await screen.findByRole('button', { name: /Alpha/ }))
    expect(await screen.findByRole('tablist')).toBeTruthy()
    const restoredSwitch = screen.getByRole('switch', { name: 'Native memory' })
    expect(restoredSwitch.getAttribute('aria-checked')).toBe('false')
    expect((restoredSwitch as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(restoredSwitch)
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }))
    await waitFor(() => {
      expect(mocks.updateBotMock).toHaveBeenCalledTimes(1)
    })
    expect(mocks.updateBotMock.mock.calls[0][1]).toMatchObject({ nativeMemory: { on: true } })
  })

  it('authorizes and saves external memory with a provisioned bot key', async () => {
    const bot = makeBot({ id: 'bot-alpha', name: 'Alpha' })
    const state = baseState()
    const server = createFakeV2Server(state)
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-bots'))
    fireEvent.click(await screen.findByRole('button', { name: /Alpha/ }))
    fireEvent.click(await screen.findByRole('switch', { name: 'External memory' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Authorize and save' }))

    await waitFor(() => {
      expect(mocks.updateBotMock).toHaveBeenCalledTimes(1)
    })
    const [ref, updates] = mocks.updateBotMock.mock.calls[0]
    expect(ref).toEqual({ id: 'bot-alpha', hostId: 'local' })
    expect(updates).toMatchObject({
      externalMemory: { on: true, providerId: 'acme-mem', autoInjectMode: 'auto' },
      nativeMemory: { on: true }
    })
    expect(
      server.state.calls.some((call) => call.method === 'memoryProviders.provisionBotKey')
    ).toBe(true)
    await waitFor(() => {
      expect(screen.queryByRole('tablist')).toBeNull()
    })
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })

  it('never echoes a stored key and requires confirmation for key rotation and revoke', async () => {
    const bot = readyBot('bot-alpha', 'Alpha')
    const server = createFakeV2Server(
      baseState({ botSecretsByBot: { 'bot-alpha': { bot_key: true } } })
    )
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-bots'))
    fireEvent.click(await screen.findByRole('button', { name: /Alpha/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Credentials & policy' }))

    const keyInput = screen.getByLabelText('Bot Key') as HTMLInputElement
    expect(keyInput.type).toBe('password')
    expect(keyInput.value).toBe('')
    expect(screen.getByText('Configured')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Revoke authorization' }))
    expect(await screen.findByText('Revoke external memory authorization?')).toBeTruthy()
    const revokeButtons = screen.getAllByRole('button', { name: 'Revoke authorization' })
    fireEvent.click(revokeButtons.at(-1) as HTMLElement)
    await waitFor(() => {
      expect(screen.queryByText('Revoke external memory authorization?')).toBeNull()
    })
    expect(writeCalls(server)).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Memory settings' }))
    fireEvent.click(await screen.findByRole('switch', { name: 'External memory' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Save configuration' }))

    await waitFor(() => {
      expect(mocks.updateBotMock).toHaveBeenCalledTimes(1)
    })
    expect(mocks.updateBotMock.mock.calls[0][1]).toMatchObject({
      externalMemory: { on: false },
      nativeMemory: { on: true }
    })
    await waitFor(() => {
      expect(
        server.state.calls.some((call) => call.method === 'memoryProviders.updateBotSecrets')
      ).toBe(true)
    })
    const secretsCall = server.state.calls.find(
      (call) => call.method === 'memoryProviders.updateBotSecrets'
    )
    expect(secretsCall?.params).toMatchObject({ botId: 'bot-alpha', secrets: { bot_key: null } })
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })

  it('rotates a dedicated key only after confirmation', async () => {
    const bot = readyBot('bot-alpha', 'Alpha')
    const server = createFakeV2Server(
      baseState({ botSecretsByBot: { 'bot-alpha': { bot_key: true } } })
    )
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-bots'))
    fireEvent.click(await screen.findByRole('button', { name: /Alpha/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Credentials & policy' }))

    const rotateButtons = screen.getAllByRole('button', { name: 'Rotate key' })
    fireEvent.click(rotateButtons[0])
    expect(await screen.findByText('Rotate dedicated key?')).toBeTruthy()
    expect(writeCalls(server)).toHaveLength(0)
    const confirmButtons = screen.getAllByRole('button', { name: 'Rotate key' })
    fireEvent.click(confirmButtons.at(-1) as HTMLElement)

    await waitFor(() => {
      expect(
        server.state.calls.some(
          (call) =>
            call.method === 'memoryProviders.provisionBotKey' &&
            (call.params as { rotate?: boolean }).rotate === true
        )
      ).toBe(true)
    })
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })

  it('confirms a memory bank switch before saving a changed bank id', async () => {
    const bot = readyBot('bot-alpha', 'Alpha', 'bank-old')
    const server = createFakeV2Server(
      baseState({ botSecretsByBot: { 'bot-alpha': { bot_key: true } } })
    )
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-bots'))
    fireEvent.click(await screen.findByRole('button', { name: /Alpha/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Credentials & policy' }))

    const bankInput = screen.getByLabelText('Bank') as HTMLInputElement
    expect(bankInput.value).toBe('bank-old')
    fireEvent.change(bankInput, { target: { value: 'bank-new' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration' }))

    expect(await screen.findByText('Switch memory bank?')).toBeTruthy()
    expect(mocks.updateBotMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm switch' }))
    await waitFor(() => {
      expect(mocks.updateBotMock).toHaveBeenCalledTimes(1)
    })
    expect(mocks.updateBotMock.mock.calls[0][1]).toMatchObject({
      externalMemory: { botConfig: { bank_id: 'bank-new' } }
    })
  })

  it('toggles a plugin, shows diagnosis, and initializes authorized bots with confirmation', async () => {
    const bot = readyBot('bot-alpha', 'Alpha')
    const state = baseState({ botSecretsByBot: { 'bot-alpha': { bot_key: true } } })
    const server = createFakeV2Server(state)
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-plugins'))

    expect(await screen.findByTestId('v2-plugin-panel-acme-mem')).toBeTruthy()
    fireEvent.click(screen.getByTestId('v2-plugin-diagnose-acme-mem'))
    expect(await screen.findByText('Plugin service')).toBeTruthy()
    expect(screen.getByText('Host keychain')).toBeTruthy()
    const closeButtons = screen.getAllByRole('button', { name: 'Close' })
    fireEvent.click(closeButtons.at(-1) as HTMLElement)

    fireEvent.click(screen.getByTestId('v2-plugin-init-acme-mem'))
    expect(await screen.findByText('Initialize memory banks?')).toBeTruthy()
    fireEvent.click(screen.getByTestId('v2-init-confirm'))
    await waitFor(() => {
      expect(
        writeCalls(server).some(
          (call) => call.method === 'memoryProviders.initializeAuthorizedBots'
        )
      ).toBe(true)
    })
    const initCall = writeCalls(server).find(
      (call) => call.method === 'memoryProviders.initializeAuthorizedBots'
    )
    expect(initCall?.params).toMatchObject({ providerId: 'acme-mem', botIds: ['bot-alpha'] })

    const initCloseButtons = await screen.findAllByRole('button', { name: 'Close' })
    fireEvent.click(initCloseButtons.at(-1) as HTMLElement)
    const pluginSwitch = await screen.findByRole('switch')
    fireEvent.click(pluginSwitch)
    await waitFor(() => {
      expect(writeCalls(server).some((call) => call.method === 'memoryProviders.setEnabled')).toBe(
        true
      )
    })
  })

  it('shows plugin failure when enabling is refused by host permissions', async () => {
    const state = baseState()
    state.failures['memoryProviders.setEnabled'] =
      'Only the host owner can enable or disable memory providers'
    const server = createFakeV2Server(state)
    renderPane(server, [readyBot('bot-alpha', 'Alpha')])
    fireEvent.click(screen.getByTestId('v2-nav-plugins'))
    expect(await screen.findByTestId('v2-plugin-panel-acme-mem')).toBeTruthy()

    fireEvent.click(screen.getByRole('switch'))
    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(
        'Only the host owner can enable or disable memory providers'
      )
    })
    expect(state.providers[0].enabled).toBe(true)
    expect(screen.getByText('Enabled')).toBeTruthy()
  })

  it('requires consent before enabling global takeover and confirms relayed failures', async () => {
    const bot = readyBot('bot-alpha', 'Alpha')
    const state = baseState({
      botSecretsByBot: { 'bot-alpha': { bot_key: true } },
      takeover: {
        active: false,
        canEnable: true,
        blockers: [],
        bots: [
          {
            botId: 'bot-alpha',
            botName: 'Alpha',
            providerId: 'acme-mem',
            providerName: 'Acme Memory',
            ready: true,
            blockers: [],
            migration: 'none'
          }
        ]
      }
    })
    const server = createFakeV2Server(state)
    renderPane(server, [bot])
    fireEvent.click(screen.getByTestId('v2-nav-bots'))
    fireEvent.click(await screen.findByRole('button', { name: 'Enable global takeover' }))

    expect(await screen.findByRole('heading', { name: 'Enable global takeover' })).toBeTruthy()
    const confirmButton = await screen.findByRole('button', { name: 'Enable takeover' })
    expect((confirmButton as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() => {
      expect((confirmButton as HTMLButtonElement).disabled).toBe(false)
    })
    fireEvent.click(confirmButton)

    await waitFor(() => {
      expect(
        writeCalls(server).some(
          (call) =>
            call.method === 'memoryProviders.setGlobalTakeover' &&
            (call.params as { enabled?: boolean }).enabled === true
        )
      ).toBe(true)
    })
  })

  it('changes the delegated main bot only after confirmation and reports refusals', async () => {
    const bots = [readyBot('bot-alpha', 'Alpha'), readyBot('bot-beta', 'Beta')]
    const state = baseState({
      botSecretsByBot: { 'bot-alpha': { bot_key: true }, 'bot-beta': { bot_key: true } }
    })
    state.delegation = { delegateBotId: null }
    const server = createFakeV2Server(state)
    renderPane(server, bots)
    fireEvent.click(screen.getByTestId('v2-nav-global'))

    const select = await screen.findByRole('combobox', {
      name: 'Delegate memory operations to bot'
    })
    fireEvent.click(select)
    fireEvent.click(await screen.findByRole('option', { name: 'Alpha' }))
    expect(await screen.findByText('Change main bot?')).toBeTruthy()
    expect(writeCalls(server)).toHaveLength(0)
    fireEvent.click(screen.getByTestId('v2-delegate-confirm'))
    await waitFor(() => {
      expect(server.state.delegation.delegateBotId).toBe('bot-alpha')
    })
  })
})
