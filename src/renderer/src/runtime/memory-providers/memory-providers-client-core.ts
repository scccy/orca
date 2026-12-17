import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'

const MEMORY_PROVIDERS_CHANGED_EVENT = 'orca:memory-providers-changed'

export function emitMemoryProvidersChanged(hostId: ExecutionHostId): void {
  if (typeof window === 'undefined') {
    return
  }
  window.dispatchEvent(new CustomEvent(MEMORY_PROVIDERS_CHANGED_EVENT, { detail: { hostId } }))
}

export function onMemoryProvidersChanged(
  listener: () => void,
  hostId?: ExecutionHostId
): () => void {
  if (typeof window === 'undefined') {
    return () => {}
  }
  const handler = (event: Event): void => {
    if (!(event instanceof CustomEvent)) {
      return
    }
    const detail: unknown = event.detail
    const changedHostId =
      typeof detail === 'object' && detail !== null && 'hostId' in detail ? detail.hostId : null
    if (!hostId || !changedHostId || changedHostId === hostId) {
      listener()
    }
  }
  window.addEventListener(MEMORY_PROVIDERS_CHANGED_EVENT, handler)
  return () => window.removeEventListener(MEMORY_PROVIDERS_CHANGED_EVENT, handler)
}

export function call<T>(
  target: RuntimeClientTarget,
  method: string,
  params?: Readonly<Record<string, unknown>>
): Promise<T> {
  return callRuntimeRpc<T>(target, `memoryProviders.${method}`, params)
}
