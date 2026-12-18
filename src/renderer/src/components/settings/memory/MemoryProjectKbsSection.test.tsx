// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  MemoryProviderPrBotProject,
  PublicMemoryProviderInfo,
  SharedKnowledgeProjectKbInfo
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { emitMemoryProvidersChanged } from '@/runtime/memory-providers/memory-providers-client'
import { MemoryBotConfigSection } from './MemoryBotConfigSection'
import { MemoryProjectKbsSection } from './MemoryProjectKbsSection'

const { callRuntimeRpcMock, openBotSessionMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn(),
  openBotSessionMock: vi.fn()
}))
const hostBotsRef: { current: Bot[] } = { current: [] }

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

vi.mock('@/lib/bot-catalog', () => ({
  useHostBots: () => hostBotsRef.current,
  refreshBotHost: vi.fn(async () => {})
}))

vi.mock('@/components/bots/bot-session-open', () => ({
  openBotSession: (...args: unknown[]) => openBotSessionMock(...args)
}))

vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: () => []
}))

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-a',
    name: 'Alpha',
    hostId: 'local',
    folder: 'alpha',
    folderWorkspaceId: 'folder-a',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides
  }
}

function makeProvider(sharedKnowledgeDocs = true): PublicMemoryProviderInfo {
  return {
    descriptor: {
      id: 'fake-mem',
      pluginId: 'fake.memory',
      name: 'Fake Memory',
      version: '1.0.0',
      summary: 'Fake provider',
      capabilities: {
        autoInject: false,
        autoRetain: false,
        sharedKnowledgeBase: true,
        autoProvisionBotKey: false,
        ...(sharedKnowledgeDocs ? { sharedKnowledgeDocs: true } : {})
      },
      adminConfigSchema: [],
      botConfigSchema: []
    },
    enabled: true,
    adminConfig: {},
    adminSecretConfigured: {},
    botSecretConfigured: {},
    workerState: 'running',
    pluginKey: 'fake.memory',
    recallTimeoutMs: 5000,
    retainTimeoutMs: 15000
  }
}

const KB_A: SharedKnowledgeProjectKbInfo = {
  projectKey: 'proj-a',
  kbId: 'kb-a',
  name: 'Alpha KB',
  linkedBotIds: ['bot-a'],
  docCount: 2,
  lastSyncedAt: '2026-01-01T00:00:00.000Z'
}

const PRBOT_A: MemoryProviderPrBotProject = {
  botId: 'bot-a',
  projectKey: 'proj-a',
  botName: 'Alpha',
  grantedAt: 1000
}

function mockProviders(prBots: MemoryProviderPrBotProject[]): void {
  callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
    if (method === 'memoryProviders.listProjectKbs') {
      return { supported: true, kbs: [KB_A] }
    }
    if (method === 'memoryProviders.listPrBots') {
      return { projects: prBots }
    }
    throw new Error(`Unexpected RPC ${method}`)
  })
}

function calledMethods(): string[] {
  return callRuntimeRpcMock.mock.calls.flatMap((call) =>
    typeof call[1] === 'string' ? [call[1]] : []
  )
}

function knowledgeActionMethods(): string[] {
  return calledMethods().filter(
    (method) =>
      method !== 'memoryProviders.listProjectKbs' && method !== 'memoryProviders.listPrBots'
  )
}

beforeEach(async () => {
  callRuntimeRpcMock.mockReset()
  openBotSessionMock.mockReset()
  hostBotsRef.current = [makeBot({ chatSessionId: 'chat-a' })]
  mockProviders([PRBOT_A])
  await setRendererUiLanguage('en')
})

afterEach(() => {
  cleanup()
})

describe('MemoryProjectKbsSection PRBot guidance', () => {
  it('opens the authorized PRBot chat without issuing document or binding requests', async () => {
    const user = userEvent.setup()
    render(<MemoryProjectKbsSection target={LOCAL_TARGET} providers={[makeProvider()]} />)

    await screen.findByText('Alpha KB')
    await user.click(screen.getByRole('button', { name: 'Manage' }))

    await screen.findByText('Authorized PRBot: Alpha')
    expect(screen.getByTestId('project-kb-prbot-guidance')).toBeTruthy()
    expect(knowledgeActionMethods()).toEqual([])

    await user.click(screen.getByRole('button', { name: 'Open PRBot chat' }))

    expect(openBotSessionMock).toHaveBeenCalledTimes(1)
    expect(openBotSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'bot-a' }),
      'chat-a'
    )
    expect(calledMethods().sort()).toEqual([
      'memoryProviders.listPrBots',
      'memoryProviders.listProjectKbs'
    ])
  })

  it('selects the PRBot authorized for this project and reports a PRBot without a chat', async () => {
    const user = userEvent.setup()
    hostBotsRef.current = [
      makeBot({ id: 'bot-a', name: 'Alpha', chatSessionId: 'chat-a' }),
      makeBot({ id: 'bot-b', name: 'Beta', chatSessionId: 'chat-b' }),
      makeBot({ id: 'bot-c', name: 'Gamma', chatSessionId: null })
    ]
    mockProviders([
      {
        botId: 'bot-a',
        projectKey: 'proj-other',
        botName: 'Alpha',
        grantedAt: 1000
      },
      {
        botId: 'bot-b',
        projectKey: 'proj-a',
        botName: 'Beta',
        grantedAt: 1000
      },
      {
        botId: 'bot-c',
        projectKey: 'proj-a',
        botName: 'Gamma',
        grantedAt: 1000
      }
    ])
    render(<MemoryProjectKbsSection target={LOCAL_TARGET} providers={[makeProvider()]} />)

    await screen.findByText('Alpha KB')
    await user.click(screen.getByRole('button', { name: 'Manage' }))
    await screen.findByRole('combobox', { name: 'Select authorized PRBot' })

    await user.click(screen.getByRole('button', { name: 'Open PRBot chat' }))
    expect(openBotSessionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'bot-b' }),
      'chat-b'
    )

    await user.click(screen.getByRole('combobox', { name: 'Select authorized PRBot' }))
    expect(screen.queryByRole('option', { name: 'Alpha' })).toBeNull()
    await user.click(screen.getByRole('option', { name: 'Gamma' }))

    await screen.findByText(/PRBot Gamma has no chat session yet/)
    expect(screen.queryByRole('button', { name: 'Open PRBot chat' })).toBeNull()
    expect(openBotSessionMock).toHaveBeenCalledTimes(1)
    expect(knowledgeActionMethods()).toEqual([])
  })

  it('explains missing authorization, capability degradation, and revoked access without disallowed calls', async () => {
    const user = userEvent.setup()
    mockProviders([])
    const { rerender } = render(
      <MemoryProjectKbsSection target={LOCAL_TARGET} providers={[makeProvider()]} />
    )

    await screen.findByText('Alpha KB')
    await user.click(screen.getByRole('button', { name: 'Manage' }))
    await screen.findByText(/No PRBot is authorized for project proj-a/)
    expect(screen.queryByRole('button', { name: 'Open PRBot chat' })).toBeNull()
    expect(knowledgeActionMethods()).toEqual([])

    mockProviders([PRBOT_A])
    await act(async () => {
      emitMemoryProvidersChanged('local')
    })
    await screen.findByText('Authorized PRBot: Alpha')

    mockProviders([])
    await act(async () => {
      emitMemoryProvidersChanged('local')
    })
    await screen.findByText(/No PRBot is authorized for project proj-a/)
    expect(screen.queryByRole('button', { name: 'Open PRBot chat' })).toBeNull()

    await setRendererUiLanguage('zh')
    rerender(<MemoryProjectKbsSection target={LOCAL_TARGET} providers={[makeProvider(false)]} />)
    await screen.findByText(/项目 proj-a 尚无已授权的 PRBot/)
    expect(knowledgeActionMethods()).toEqual([])
  })

  it('shows capability degradation while keeping the PRBot chat entry usable', async () => {
    const user = userEvent.setup()
    render(<MemoryProjectKbsSection target={LOCAL_TARGET} providers={[makeProvider(false)]} />)

    await screen.findByText('Alpha KB')
    await user.click(screen.getByRole('button', { name: 'Manage' }))
    await screen.findByText(/does not declare document management support/)

    await user.click(screen.getByRole('button', { name: 'Open PRBot chat' }))
    expect(openBotSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'bot-a' }),
      'chat-a'
    )
    await waitFor(() => expect(knowledgeActionMethods()).toEqual([]))
  })

  it('shows the adopted-terminal memory limitation in settings in both languages', async () => {
    render(<MemoryBotConfigSection target={LOCAL_TARGET} />)
    expect(
      screen.getByText(/same Bot takes over the same still-running Orca terminal/)
    ).toBeTruthy()

    await setRendererUiLanguage('zh')
    cleanup()
    render(<MemoryBotConfigSection target={LOCAL_TARGET} />)
    expect(await screen.findByText(/同一 Bot 在同一个仍在运行的 Orca 终端上接续/)).toBeTruthy()
  })
})
