// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  MemoryProviderMigrationPreviewResult,
  PublicMemoryProviderInfo
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { MemoryMigrationSection } from './MemoryMigrationSection'

const { callRuntimeRpcMock, hostBotsRef } = vi.hoisted(() => {
  const ref: { current: Bot[] } = { current: [] }
  return { callRuntimeRpcMock: vi.fn(), hostBotsRef: ref }
})

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

vi.mock('@/lib/bot-catalog', () => ({
  useHostBots: () => hostBotsRef.current
}))

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const REMOTE_TARGET: RuntimeClientTarget = { kind: 'environment', environmentId: 'remote-2' }

const PROVIDER: PublicMemoryProviderInfo = {
  descriptor: {
    id: 'fake-mem',
    pluginId: 'fake.memory',
    name: 'Fake Memory',
    version: '1.0.0',
    summary: 'Fake memory provider',
    capabilities: {
      autoInject: true,
      autoRetain: true,
      sharedKnowledgeBase: false,
      autoProvisionBotKey: true,
      nativeMemoryMigration: true
    },
    adminConfigSchema: [],
    botConfigSchema: [{ key: 'bank_id', label: 'Bank', type: 'string', uniquePerBot: true }]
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

const SECOND_PROVIDER: PublicMemoryProviderInfo = {
  ...PROVIDER,
  descriptor: {
    ...PROVIDER.descriptor,
    id: 'other-mem',
    pluginId: 'other.memory',
    name: 'Other Memory'
  }
}

const previewFor = (
  providerId: string,
  botIds: string[]
): MemoryProviderMigrationPreviewResult => ({
  providerId,
  supported: true,
  capabilitiesDeclared: true,
  source: 'native-memory',
  bots: botIds.map((botId) => ({
    botId,
    botName: botId === 'bot-a' ? 'Bot Alpha' : 'Bot Beta',
    authorized: true,
    status: 'ready',
    blockers: [],
    source: {
      files: [{ path: 'MEMORY.md', bytes: 20, chars: 20, sha256: 'a' }],
      totalFiles: 1,
      totalChars: 20,
      totalBytes: 20,
      digest: `digest-${botId}`
    },
    previewToken: `${providerId}-${botId}-token`,
    expiresAt: 1_900_000_000_000
  }))
})

function installDynamicMock(): void {
  callRuntimeRpcMock.mockImplementation(
    async (
      _target: unknown,
      method: string,
      params?: {
        providerId?: string
        botIds?: string[]
        bots?: { botId: string; previewToken: string }[]
      }
    ) => {
      if (method === 'memoryProviders.previewMigration') {
        return previewFor(params?.providerId ?? 'fake-mem', params?.botIds ?? [])
      }
      if (method === 'memoryProviders.cancelMigration') {
        return {
          providerId: params?.providerId ?? 'fake-mem',
          cancelledBotIds: params?.botIds ?? []
        }
      }
      if (method === 'memoryProviders.confirmMigration') {
        const bots = params?.bots ?? []
        return {
          providerId: params?.providerId ?? 'fake-mem',
          results: bots.map((bot) => ({
            botId: bot.botId,
            botName: bot.botId === 'bot-a' ? 'Bot Alpha' : 'Bot Beta',
            status: 'migrated',
            filesImported: 1,
            charsImported: 20,
            recallVerification: { verified: true, matchedCount: 1 },
            retryable: false
          })),
          summary: {
            total: bots.length,
            migrated: bots.length,
            alreadyMigrated: 0,
            failed: 0,
            skipped: 0
          }
        }
      }
      return {}
    }
  )
}

function makeBoundBot(id: string, name: string, bank: string): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `ws-${id}`,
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
    externalMemory: { on: true, providerId: 'fake-mem', botConfig: { bank_id: bank } }
  }
}

const PREVIEW: MemoryProviderMigrationPreviewResult = {
  providerId: 'fake-mem',
  supported: true,
  capabilitiesDeclared: true,
  source: 'native-memory',
  bots: [
    {
      botId: 'bot-a',
      botName: 'Bot Alpha',
      authorized: true,
      status: 'ready',
      blockers: [],
      source: {
        files: [{ path: 'MEMORY.md', bytes: 20, chars: 20, sha256: 'a' }],
        totalFiles: 1,
        totalChars: 20,
        totalBytes: 20,
        digest: 'digest-a'
      },
      previewToken: 'token-a',
      expiresAt: 1_900_000_000_000
    }
  ]
}

beforeEach(() => {
  callRuntimeRpcMock.mockReset()
  hostBotsRef.current = [
    makeBoundBot('bot-a', 'Bot Alpha', 'bank-bot-a'),
    makeBoundBot('bot-b', 'Bot Beta', 'bank-bot-b')
  ]
  callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: string) => {
    if (method === 'memoryProviders.previewMigration') {
      return PREVIEW
    }
    if (method === 'memoryProviders.cancelMigration') {
      return { providerId: 'fake-mem', cancelledBotIds: ['bot-a'] }
    }
    if (method === 'memoryProviders.confirmMigration') {
      return {
        providerId: 'fake-mem',
        results: [
          {
            botId: 'bot-a',
            botName: 'Bot Alpha',
            status: 'migrated',
            filesImported: 1,
            charsImported: 20,
            recallVerification: { verified: true, matchedCount: 1 },
            retryable: false
          }
        ],
        summary: { total: 1, migrated: 1, alreadyMigrated: 0, failed: 0, skipped: 0 }
      }
    }
    return {}
  })
})

afterEach(() => {
  cleanup()
})

describe('MemoryMigrationSection', () => {
  it('shows source bot to target bank mapping and preview/return/cancel perform only the expected calls', async () => {
    render(<MemoryMigrationSection target={LOCAL_TARGET} providers={[PROVIDER]} />)
    expect(screen.getByText('Bot Alpha')).toBeTruthy()
    expect(screen.getByText(/Target bank: bank-bot-a/)).toBeTruthy()
    expect(screen.getByText(/Target bank: bank-bot-b/)).toBeTruthy()

    fireEvent.click(screen.getByLabelText(/Bot Alpha/))
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    await waitFor(() => expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1))
    expect(callRuntimeRpcMock).toHaveBeenCalledWith(
      LOCAL_TARGET,
      'memoryProviders.previewMigration',
      {
        providerId: 'fake-mem',
        botIds: ['bot-a']
      }
    )
    expect(await screen.findByText('MEMORY.md')).toBeTruthy()
    expect(screen.getAllByText(/Target bank: bank-bot-a/)).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.queryByText('MEMORY.md')).toBeNull()
    expect(screen.getAllByText(/Target bank: bank-bot-a/)).toHaveLength(1)
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)

    expect(screen.getByLabelText(/Bot Alpha/)).toHaveProperty('checked', true)
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    await screen.findByText('MEMORY.md')
    fireEvent.click(screen.getByRole('button', { name: /Cancel preview/ }))
    await waitFor(() =>
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        LOCAL_TARGET,
        'memoryProviders.cancelMigration',
        { providerId: 'fake-mem', botIds: ['bot-a'] }
      )
    )
    expect(screen.queryByText('MEMORY.md')).toBeNull()
  })

  it('requires explicit confirmation before confirming migration and shows recall verification', async () => {
    render(<MemoryMigrationSection target={LOCAL_TARGET} providers={[PROVIDER]} />)
    fireEvent.click(screen.getByLabelText(/Bot Alpha/))
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    await screen.findByText('MEMORY.md')
    const confirmButton = screen.getByRole('button', { name: /Confirm migration/ })
    expect(confirmButton).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByLabelText(/I confirm importing/))
    expect(confirmButton).toHaveProperty('disabled', false)
    fireEvent.click(confirmButton)
    await waitFor(() =>
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        LOCAL_TARGET,
        'memoryProviders.confirmMigration',
        {
          providerId: 'fake-mem',
          confirm: true,
          bots: [{ botId: 'bot-a', previewToken: 'token-a' }]
        }
      )
    )
    expect(await screen.findByText('Recall verified')).toBeTruthy()
    const calledMethods = callRuntimeRpcMock.mock.calls.map((call) => String(call[1]))
    expect(calledMethods.some((method) => method.includes('Takeover'))).toBe(false)
  })

  it('invalidates the preview when bot selection changes and ignores late preview responses', async () => {
    installDynamicMock()
    render(<MemoryMigrationSection target={LOCAL_TARGET} providers={[PROVIDER]} />)
    fireEvent.click(screen.getByLabelText(/Bot Alpha/))
    fireEvent.click(screen.getByLabelText(/Bot Beta/))
    let resolvePreview!: (value: MemoryProviderMigrationPreviewResult) => void
    callRuntimeRpcMock.mockImplementation((_target: unknown, method: string) =>
      method === 'memoryProviders.previewMigration'
        ? new Promise<MemoryProviderMigrationPreviewResult>((resolve) => {
            resolvePreview = resolve
          })
        : Promise.resolve({})
    )
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    await waitFor(() => expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByLabelText(/Bot Beta/))
    resolvePreview(previewFor('fake-mem', ['bot-a', 'bot-b']))
    await waitFor(() => expect(screen.queryByText('MEMORY.md')).toBeNull())
    expect(screen.queryByRole('button', { name: /Confirm migration/ })).toBeNull()

    installDynamicMock()
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    await screen.findByText('MEMORY.md')
    expect(screen.getAllByText('Bot Alpha')).toHaveLength(2)
    fireEvent.click(screen.getByLabelText(/I confirm importing/))
    fireEvent.click(screen.getByRole('button', { name: /Confirm migration/ }))
    await waitFor(() =>
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        LOCAL_TARGET,
        'memoryProviders.confirmMigration',
        {
          providerId: 'fake-mem',
          confirm: true,
          bots: [{ botId: 'bot-a', previewToken: 'fake-mem-bot-a-token' }]
        }
      )
    )
  })

  it('invalidates a resolved preview when deselecting a bot and confirms only the new preview', async () => {
    installDynamicMock()
    render(<MemoryMigrationSection target={LOCAL_TARGET} providers={[PROVIDER]} />)
    fireEvent.click(screen.getByLabelText(/Bot Alpha/))
    fireEvent.click(screen.getByLabelText(/Bot Beta/))
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    expect(await screen.findAllByText('MEMORY.md')).toHaveLength(2)
    expect(screen.getAllByText(/Target bank: bank-bot-b/)).toHaveLength(2)
    fireEvent.click(screen.getByLabelText(/Bot Beta/))
    expect(screen.queryByText('MEMORY.md')).toBeNull()
    expect(screen.queryByRole('button', { name: /Confirm migration/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    await screen.findByText('MEMORY.md')
    fireEvent.click(screen.getByLabelText(/I confirm importing/))
    fireEvent.click(screen.getByRole('button', { name: /Confirm migration/ }))
    await waitFor(() =>
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        LOCAL_TARGET,
        'memoryProviders.confirmMigration',
        {
          providerId: 'fake-mem',
          confirm: true,
          bots: [{ botId: 'bot-a', previewToken: 'fake-mem-bot-a-token' }]
        }
      )
    )
  })

  it('invalidates previews on provider switch, ignores late old-provider previews, and re-previews', async () => {
    render(<MemoryMigrationSection target={LOCAL_TARGET} providers={[PROVIDER, SECOND_PROVIDER]} />)
    fireEvent.click(screen.getByLabelText(/Bot Alpha/))
    let resolvePreview!: (value: MemoryProviderMigrationPreviewResult) => void
    callRuntimeRpcMock.mockImplementation((_target: unknown, method: string) =>
      method === 'memoryProviders.previewMigration'
        ? new Promise<MemoryProviderMigrationPreviewResult>((resolve) => {
            resolvePreview = resolve
          })
        : Promise.resolve({})
    )
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    await waitFor(() => expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('combobox', { name: 'Migration provider' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Other Memory' }))
    resolvePreview(previewFor('fake-mem', ['bot-a']))
    await waitFor(() => expect(screen.queryByText('MEMORY.md')).toBeNull())
    expect(screen.queryByRole('button', { name: /Confirm migration/ })).toBeNull()

    installDynamicMock()
    fireEvent.click(screen.getByLabelText(/Bot Alpha/))
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    await screen.findByText('MEMORY.md')
    fireEvent.click(screen.getByLabelText(/I confirm importing/))
    fireEvent.click(screen.getByRole('button', { name: /Confirm migration/ }))
    await waitFor(() =>
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        LOCAL_TARGET,
        'memoryProviders.confirmMigration',
        {
          providerId: 'other-mem',
          confirm: true,
          bots: [{ botId: 'bot-a', previewToken: 'other-mem-bot-a-token' }]
        }
      )
    )
  })

  it('invalidates previews on host switch and re-previews on the new target', async () => {
    installDynamicMock()
    const { rerender } = render(
      <MemoryMigrationSection target={LOCAL_TARGET} providers={[PROVIDER]} />
    )
    fireEvent.click(screen.getByLabelText(/Bot Alpha/))
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    await screen.findByText('MEMORY.md')
    rerender(<MemoryMigrationSection target={REMOTE_TARGET} providers={[PROVIDER]} />)
    expect(screen.queryByText('MEMORY.md')).toBeNull()
    expect(screen.queryByRole('button', { name: /Confirm migration/ })).toBeNull()
    fireEvent.click(screen.getByLabelText(/Bot Alpha/))
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    await screen.findByText('MEMORY.md')
    fireEvent.click(screen.getByLabelText(/I confirm importing/))
    fireEvent.click(screen.getByRole('button', { name: /Confirm migration/ }))
    await waitFor(() =>
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        REMOTE_TARGET,
        'memoryProviders.confirmMigration',
        {
          providerId: 'fake-mem',
          confirm: true,
          bots: [{ botId: 'bot-a', previewToken: 'fake-mem-bot-a-token' }]
        }
      )
    )
  })

  it('cancels only the bots in the current preview scope', async () => {
    installDynamicMock()
    render(<MemoryMigrationSection target={LOCAL_TARGET} providers={[PROVIDER]} />)
    fireEvent.click(screen.getByLabelText(/Bot Alpha/))
    fireEvent.click(screen.getByLabelText(/Bot Beta/))
    fireEvent.click(screen.getByRole('button', { name: /Preview selected bots/ }))
    expect(await screen.findAllByText('MEMORY.md')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: /Cancel preview/ }))
    await waitFor(() =>
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        LOCAL_TARGET,
        'memoryProviders.cancelMigration',
        { providerId: 'fake-mem', botIds: ['bot-a', 'bot-b'] }
      )
    )
    const calledMethods = callRuntimeRpcMock.mock.calls.map((call) => String(call[1]))
    expect(calledMethods).not.toContain('memoryProviders.confirmMigration')
    expect(screen.queryByText('MEMORY.md')).toBeNull()
  })
})
