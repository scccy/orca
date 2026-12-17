// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemoryProviderGlobalTakeoverStatus } from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { MemoryGlobalTakeoverSection } from './MemoryGlobalTakeoverSection'

const { callRuntimeRpcMock } = vi.hoisted(() => ({ callRuntimeRpcMock: vi.fn() }))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const REMOTE_TARGET: RuntimeClientTarget = { kind: 'environment', environmentId: 'remote-2' }

function readyStatus(active = false): MemoryProviderGlobalTakeoverStatus {
  return {
    active,
    ...(active ? { activatedAt: 1_900_000_000_000 } : {}),
    canEnable: true,
    blockers: [],
    bots: [
      {
        botId: 'bot-a',
        botName: 'Bot Alpha',
        providerId: 'fake-mem',
        providerName: 'Fake Memory',
        ready: true,
        blockers: [],
        migration: 'none'
      },
      {
        botId: 'bot-b',
        botName: 'Bot Beta',
        providerId: 'fake-mem',
        providerName: 'Fake Memory',
        ready: true,
        blockers: [],
        migration: 'completed'
      }
    ]
  }
}

function installMock(handler: (method: string, params: unknown) => unknown): void {
  callRuntimeRpcMock.mockImplementation(
    async (_target: unknown, method: string, params: unknown) => await handler(method, params)
  )
}

beforeEach(() => {
  callRuntimeRpcMock.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('MemoryGlobalTakeoverSection', () => {
  it('requires explicit confirmation and sends confirm:true without migration calls', async () => {
    let current = readyStatus(false)
    installMock((method, params) => {
      if (method === 'memoryProviders.getGlobalTakeover') {
        return current
      }
      if (method === 'memoryProviders.setGlobalTakeover') {
        expect(params).toEqual({ enabled: true, confirm: true })
        current = readyStatus(true)
        return current
      }
      throw new Error(`unexpected method ${method}`)
    })

    render(<MemoryGlobalTakeoverSection target={LOCAL_TARGET} />)
    const enableButton = await screen.findByRole('button', { name: 'Enable global takeover' })
    expect(enableButton).toHaveProperty('disabled', true)
    expect(screen.getAllByText('Ready')).toHaveLength(2)
    expect(screen.getByText('Migration: completed')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox'))
    expect(enableButton).toHaveProperty('disabled', false)
    fireEvent.click(enableButton)

    await screen.findByText('Takeover active')
    const methods = callRuntimeRpcMock.mock.calls.map((call) => call[1])
    expect(methods.slice(0, 2)).toEqual([
      'memoryProviders.getGlobalTakeover',
      'memoryProviders.setGlobalTakeover'
    ])
    expect(methods.every((method) => String(method).includes('Takeover'))).toBe(true)
  })

  it('blocks enabling when a bot is not ready and shows blockers', async () => {
    const blocked: MemoryProviderGlobalTakeoverStatus = {
      ...readyStatus(false),
      canEnable: false,
      bots: [
        {
          botId: 'bot-a',
          botName: 'Bot Alpha',
          providerId: null,
          providerName: null,
          ready: false,
          blockers: ['not_authorized'],
          migration: 'failed'
        }
      ]
    }
    installMock((method) => {
      if (method === 'memoryProviders.getGlobalTakeover') {
        return blocked
      }
      throw new Error(`unexpected method ${method}`)
    })

    render(<MemoryGlobalTakeoverSection target={LOCAL_TARGET} />)
    await screen.findByText('Not ready')
    expect(screen.getByText('not_authorized')).toBeTruthy()
    expect(screen.getByText('Migration: failed')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox'))
    expect(screen.getByRole('button', { name: 'Enable global takeover' })).toHaveProperty(
      'disabled',
      true
    )
  })

  it('disables an active takeover after confirmation', async () => {
    let current = readyStatus(true)
    installMock((method, params) => {
      if (method === 'memoryProviders.getGlobalTakeover') {
        return current
      }
      if (method === 'memoryProviders.setGlobalTakeover') {
        expect(params).toEqual({ enabled: false, confirm: true })
        current = readyStatus(false)
        return current
      }
      throw new Error(`unexpected method ${method}`)
    })

    render(<MemoryGlobalTakeoverSection target={LOCAL_TARGET} />)
    await screen.findByText('Takeover active')
    const disableButton = screen.getByRole('button', { name: 'Disable global takeover' })
    expect(disableButton).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(disableButton)
    await screen.findByText('Native memory active')
    expect(screen.queryByText('Takeover active')).toBeNull()
  })

  it('ignores a late status response from the previous host after switching hosts', async () => {
    let resolveLocal: (value: MemoryProviderGlobalTakeoverStatus) => void = () => {}
    const localPromise = new Promise<MemoryProviderGlobalTakeoverStatus>((resolve) => {
      resolveLocal = resolve
    })
    callRuntimeRpcMock.mockImplementation(async (target: unknown, method: string) => {
      if (method !== 'memoryProviders.getGlobalTakeover') {
        throw new Error(`unexpected method ${method}`)
      }
      if (typeof target === 'object' && target !== null && 'environmentId' in target) {
        return readyStatus(false)
      }
      return localPromise
    })

    const { rerender } = render(<MemoryGlobalTakeoverSection target={LOCAL_TARGET} />)
    rerender(<MemoryGlobalTakeoverSection target={REMOTE_TARGET} />)
    await screen.findByText('Native memory active')
    resolveLocal({ ...readyStatus(true), bots: [] })
    await waitFor(() => {
      expect(screen.getByText('Native memory active')).toBeTruthy()
    })
    expect(screen.queryByText('Takeover active')).toBeNull()
  })
})
