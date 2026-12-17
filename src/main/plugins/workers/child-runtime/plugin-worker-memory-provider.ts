import {
  pluginError,
  pluginFailure,
  pluginResult,
  type PluginEnvelope,
  type PluginRequest
} from '../../../../shared/plugins/frames/plugin-protocol'
import type { MemoryProvider } from '../../../../shared/memory-providers/memory-provider-interface'
import { pluginWorkerMemoryProviderCallParamsSchema } from '../../../../shared/plugins/workers/plugin-host-protocol'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

async function dispatchMemoryProviderMethod(
  provider: MemoryProvider,
  method: string,
  payload: unknown
): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker dispatch routes structured RPC payloads validated by host/plugin contract.
  const arg = payload as never
  const obj = isRecord(payload) ? payload : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session lifecycle payload wraps { ctx, auth } validated by MemoryProviderPluginHost.
  const sessionCtx = (obj?.ctx ?? payload) as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session lifecycle auth is optional resolved auth supplied by MemoryProviderRegistry.
  const sessionAuth = obj?.auth as never
  switch (method) {
    case 'getDescriptor':
      return provider.descriptor
    case 'getStatus':
      return provider.getStatus(arg)
    case 'describeScopes':
      return provider.describeScopes(sessionCtx, sessionAuth)
    case 'listFieldOptions':
      return provider.listFieldOptions ? await provider.listFieldOptions(arg) : []
    case 'onSessionStart':
      return provider.onSessionStart?.(sessionCtx, sessionAuth)
    case 'beforeTurn':
      return provider.beforeTurn ? await provider.beforeTurn(arg) : null
    case 'afterTurn':
      return provider.afterTurn?.(arg)
    case 'beforeCompaction':
      return provider.beforeCompaction?.(arg)
    case 'onSessionEnd':
      return provider.onSessionEnd?.(sessionCtx, sessionAuth)
    case 'getSessionMcpConfig':
      return provider.getSessionMcpConfig
        ? await provider.getSessionMcpConfig(sessionCtx, sessionAuth)
        : null
    case 'provisionBotKey':
      if (!provider.provisionBotKey) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support provisionBotKey`
        )
      }
      return provider.provisionBotKey(arg)
    case 'recall':
      return provider.recall(arg)
    case 'write':
      return provider.write(arg)
    case 'forget':
      return provider.forget(arg)
    case 'browse':
      if (!provider.browse) {
        throw new Error(`memory provider ${provider.descriptor.id} does not support browse`)
      }
      return provider.browse(arg)
    case 'sharedKnowledge.ensureProjectKB':
      if (!provider.sharedKnowledge) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support sharedKnowledge`
        )
      }
      return provider.sharedKnowledge.ensureProjectKB(arg)
    case 'sharedKnowledge.ingestProjectDocs':
      if (!provider.sharedKnowledge) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support sharedKnowledge`
        )
      }
      return provider.sharedKnowledge.ingestProjectDocs(arg)
    case 'sharedKnowledge.linkBotToProjectKB':
      if (!provider.sharedKnowledge) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support sharedKnowledge`
        )
      }
      return provider.sharedKnowledge.linkBotToProjectKB(arg)
    case 'sharedKnowledge.unlinkBotFromProjectKB':
      if (!provider.sharedKnowledge) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support sharedKnowledge`
        )
      }
      return provider.sharedKnowledge.unlinkBotFromProjectKB(arg)
    case 'sharedKnowledge.listLinkedKBs':
      if (!provider.sharedKnowledge) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support sharedKnowledge`
        )
      }
      return provider.sharedKnowledge.listLinkedKBs(arg)
    case 'sharedKnowledge.deleteProjectKB':
      if (!provider.sharedKnowledge?.deleteProjectKB) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support sharedKnowledge.deleteProjectKB`
        )
      }
      return provider.sharedKnowledge.deleteProjectKB(arg)
    case 'sharedKnowledge.listDocuments':
      if (!provider.sharedKnowledge?.listDocuments) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support sharedKnowledge.listDocuments`
        )
      }
      return provider.sharedKnowledge.listDocuments(arg)
    case 'sharedKnowledge.getDocument':
      if (!provider.sharedKnowledge?.getDocument) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support sharedKnowledge.getDocument`
        )
      }
      return provider.sharedKnowledge.getDocument(arg)
    case 'sharedKnowledge.createDocument':
      if (!provider.sharedKnowledge?.createDocument) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support sharedKnowledge.createDocument`
        )
      }
      return provider.sharedKnowledge.createDocument(arg)
    case 'sharedKnowledge.updateDocument':
      if (!provider.sharedKnowledge?.updateDocument) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support sharedKnowledge.updateDocument`
        )
      }
      return provider.sharedKnowledge.updateDocument(arg)
    case 'sharedKnowledge.deleteDocument':
      if (!provider.sharedKnowledge?.deleteDocument) {
        throw new Error(
          `memory provider ${provider.descriptor.id} does not support sharedKnowledge.deleteDocument`
        )
      }
      return provider.sharedKnowledge.deleteDocument(arg)
    default:
      throw new Error(`unknown memory provider method "${method}"`)
  }
}

export async function handleWorkerMemoryProviderCall(deps: {
  request: PluginRequest
  providers: ReadonlyMap<string, MemoryProvider>
  withCancelSignal: <T>(requestId: number, fn: () => Promise<T>) => Promise<T>
  send: (message: PluginEnvelope) => void
  toErrorMessage: (error: unknown) => string
}): Promise<void> {
  const { request, providers, withCancelSignal, send, toErrorMessage } = deps
  const parsed = pluginWorkerMemoryProviderCallParamsSchema.safeParse(request.params)
  if (!parsed.success) {
    send(pluginFailure(request.id, pluginError('invalid_params', 'invalid memoryProvider call')))
    return
  }
  const { providerId, method, payload } = parsed.data
  const provider = providers.get(providerId)
  if (!provider) {
    send(
      pluginFailure(
        request.id,
        pluginError('unknown_method', `no memory provider registered for ${providerId}`)
      )
    )
    return
  }
  try {
    const run = () => dispatchMemoryProviderMethod(provider, method, payload)
    const result = await (typeof request.id === 'number'
      ? withCancelSignal(request.id, run)
      : run())
    send(pluginResult(request.id, result ?? null))
  } catch (error) {
    send(pluginFailure(request.id, pluginError('action_failed', toErrorMessage(error))))
  }
}
