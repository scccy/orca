import type {
  MemoryProviderConfigValue,
  MemoryProviderStatus
} from '../../../../shared/memory-providers/memory-provider-schemas'
import {
  classifyMemoryProviderStatus,
  listSupportedMemoryProviderCapabilities,
  redactMemoryProviderSecrets,
  sanitizeMemoryProviderStatus
} from '../../../../shared/memory-providers/memory-provider-diagnostics'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  MemoryProvidersDiagnoseParams,
  MemoryProvidersListParams,
  MemoryProvidersSetDelegationParams,
  MemoryProvidersSetEnabledParams,
  MemoryProvidersUpdateAdminConfigParams
} from '../../../../shared/rpc-contract/memory-providers-params'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'
import { ownerOnly } from './bots-caller-gates'
import { buildMemoryProviderRedactionOptions } from './memory-providers-provisioning'

export function requireProviderEntry(service: MemoryProviderService, providerId: string) {
  const entry = service.registry.getEntry(providerId)
  if (!entry) {
    throw new InvalidArgumentError(`Memory provider "${providerId}" is not installed`)
  }
  return entry
}

export async function assertDelegatedOrOwner(
  context: RpcContext,
  service: MemoryProviderService,
  operation: string,
  caller: { callerSessionId?: string; actingBotId?: string }
): Promise<{ caller: 'host-owner' | 'delegated-bot'; callerBotId?: string }> {
  if (!isAgentRpcCaller(context.caller)) {
    return { caller: 'host-owner' }
  }
  const delegation = await service.configStore.getDelegation()
  if (!delegation.delegateBotId || !delegation.allowedOperations.includes(operation)) {
    throw new InvalidArgumentError(
      `Only the host owner or an authorized delegate bot may run memoryProviders.${operation}`
    )
  }
  let resolvedCallerBotId = caller.actingBotId?.trim() || null
  if (caller.callerSessionId) {
    const scope = await service.scopeResolver.resolve({ sessionId: caller.callerSessionId })
    resolvedCallerBotId = scope?.bot.id ?? null
  }
  if (!resolvedCallerBotId || resolvedCallerBotId !== delegation.delegateBotId) {
    throw new InvalidArgumentError(
      `Caller is not the delegated main bot configured for memoryProviders.${operation}`
    )
  }
  return { caller: 'delegated-bot', callerBotId: resolvedCallerBotId }
}

export const MEMORY_PROVIDER_ADMIN_METHODS = [
  defineMethod({
    name: 'memoryProviders.list',
    ...notShared('workspace'),
    params: MemoryProvidersListParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      const providers = await service.registry.listEntries()
      if (!params.botId) {
        return { providers }
      }
      const enriched = await Promise.all(
        providers.map(async (info) => {
          const secretKeys = info.descriptor.botConfigSchema
            .filter((field) => field.secret)
            .map((field) => field.key)
          const botSecretConfigured = await service.credentialStore.getBotSecretConfigured(
            params.botId!,
            info.descriptor.id,
            secretKeys
          )
          return { ...info, botSecretConfigured }
        })
      )
      return { providers: enriched }
    }
  }),
  defineMethod({
    name: 'memoryProviders.setEnabled',
    ...notShared('host-admin'),
    params: MemoryProvidersSetEnabledParams,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can enable or disable memory providers')
      const service = context.runtime.memoryProviders
      requireProviderEntry(service, params.providerId)
      await service.configStore.setEnabled(params.providerId, params.enabled)
      if (!params.enabled) {
        await service.revokeWorkerMemoryProvider(params.providerId, 'provider_disabled')
      }
      return { provider: await service.registry.getPublicInfo(params.providerId) }
    }
  }),
  defineMethod({
    name: 'memoryProviders.updateAdminConfig',
    ...notShared('host-admin'),
    params: MemoryProvidersUpdateAdminConfigParams,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can update memory provider admin config')
      const service = context.runtime.memoryProviders
      const entry = requireProviderEntry(service, params.providerId)
      const schema = entry.provider.descriptor.adminConfigSchema
      const secretKeys = new Set(schema.filter((field) => field.secret).map((field) => field.key))

      const nonSecretUpdates: Record<string, MemoryProviderConfigValue> = {}
      const routedSecrets: Record<string, string | null> = {}

      for (const [key, value] of Object.entries(params.adminConfig ?? {})) {
        if (secretKeys.has(key)) {
          if (typeof value === 'string') {
            routedSecrets[key] = value
          }
        } else {
          nonSecretUpdates[key] = value
        }
      }
      for (const [key, value] of Object.entries(params.secrets ?? {})) {
        routedSecrets[key] = value
      }

      if (Object.keys(nonSecretUpdates).length > 0) {
        await service.configStore.updateAdminConfig(params.providerId, nonSecretUpdates, schema)
      }
      if (Object.keys(routedSecrets).length > 0) {
        await service.credentialStore.setAdminSecrets(params.providerId, routedSecrets)
      }
      await service.revokeWorkerMemoryProvider(params.providerId, 'provider_config_changed')
      return { provider: await service.registry.getPublicInfo(params.providerId) }
    }
  }),
  defineMethod({
    name: 'memoryProviders.getDelegation',
    ...notShared('host-admin'),
    params: null,
    handler: async (_params, context) => {
      ownerOnly(context, 'Only the host owner can view memory provider delegation settings')
      return context.runtime.memoryProviders.configStore.getDelegation()
    }
  }),
  defineMethod({
    name: 'memoryProviders.setDelegation',
    ...notShared('host-admin'),
    params: MemoryProvidersSetDelegationParams,
    handler: async (params, context) => {
      ownerOnly(context, 'Only the host owner can change memory provider delegation settings')
      if (params.delegateBotId) {
        const botExists = context.runtime.bots
          .list()
          .some((candidate) => candidate.id === params.delegateBotId)
        if (!botExists) {
          throw new InvalidArgumentError(`Delegate bot "${params.delegateBotId}" not found`)
        }
      }
      return context.runtime.memoryProviders.configStore.setDelegation({
        delegateBotId: params.delegateBotId,
        ...(params.allowedOperations ? { allowedOperations: params.allowedOperations } : {})
      })
    }
  }),
  defineMethod({
    name: 'memoryProviders.diagnose',
    ...notShared('host-admin'),
    params: MemoryProvidersDiagnoseParams,
    handler: async (params, context) => {
      const service = context.runtime.memoryProviders
      await assertDelegatedOrOwner(context, service, 'diagnose', params)
      const entry = requireProviderEntry(service, params.providerId)
      const botScope = params.botId
        ? await service.resolveBotScope({ botId: params.botId })
        : undefined
      const auth = await service.registry.resolveAuthFor(params.providerId, params.botId)
      const botConfig = botScope?.bot.externalMemory?.botConfig ?? {}
      const descriptor = entry.provider.descriptor
      const redaction = buildMemoryProviderRedactionOptions(entry, auth)
      let rawStatus: MemoryProviderStatus
      let statusError: unknown
      rawStatus = await withTimeout(
        entry.provider
          .getStatus({
            ctx: botScope?.ctx,
            auth: { ...auth, botConfig }
          })
          .catch((error: unknown) => {
            statusError = error
            return {
              ok: false,
              state: 'error' as const,
              message: `Timed out after ${entry.recallTimeoutMs}ms`,
              failureKind: 'timeout' as const
            }
          }),
        entry.recallTimeoutMs,
        {
          ok: false,
          state: 'error' as const,
          message: `Timed out after ${entry.recallTimeoutMs}ms`,
          failureKind: 'timeout' as const
        }
      )
      if (statusError) {
        const message = statusError instanceof Error ? statusError.message : String(statusError)
        rawStatus = {
          ok: false,
          state: 'error',
          message: redactMemoryProviderSecrets(message, redaction)
        }
      }
      const status = sanitizeMemoryProviderStatus(rawStatus, redaction)
      const capabilitiesDeclared = entry.capabilitiesDeclared
      return {
        providerId: params.providerId,
        enabled: await service.registry.isEnabled(params.providerId),
        status,
        classification: classifyMemoryProviderStatus({ status, capabilitiesDeclared }),
        capabilities: {
          declared: capabilitiesDeclared,
          supported: listSupportedMemoryProviderCapabilities(descriptor.capabilities)
        }
      }
    }
  })
] as const
