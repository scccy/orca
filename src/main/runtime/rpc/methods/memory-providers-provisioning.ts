import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  classifyMemoryProviderStatus,
  redactMemoryProviderSecrets,
  type MemoryProviderDiagnosisClass
} from '../../../../shared/memory-providers/memory-provider-diagnostics'
import type { MemoryProviderProvisionAuthorization } from '../../../../shared/memory-providers/memory-provider-interface'
import {
  stripSecretConfigFields,
  type MemoryProviderConfigValue
} from '../../../../shared/memory-providers/memory-provider-schemas'
import type { Bot } from '../../../../shared/bot-types'
import { botHomeFolder } from '../../../bots/bot-home'
import { advanceBotToolsEpoch } from '../../../bots/bot-tools-revision'
import type { RegisteredMemoryProviderEntry } from '../../../memory-providers/memory-provider-registry'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { InvalidArgumentError, type RpcContext } from '../core'
import {
  assertBotBindingAllowed,
  assertUniquePerBotConfig,
  bindAuthorizedBot,
  buildMemoryProviderRedactionOptions,
  sameExternalMemory,
  validateBotBinding,
  type AppliedBotExternalMemory,
  type MemoryProviderCallerAuth,
  type MemoryProviderProvisionScope
} from './memory-providers-provisioning-binding'
import { preflightCredentialStorageForProvisioning } from '../../../memory-providers/memory-credential-preflight'

export { buildMemoryProviderRedactionOptions } from './memory-providers-provisioning-binding'
export type {
  MemoryProviderCallerAuth,
  MemoryProviderProvisionScope
} from './memory-providers-provisioning-binding'

export type ProvisionBotOutcome = {
  status: 'provisioned' | 'already_initialized'
  configuredKeys: string[]
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeBotSecrets(
  raw: unknown,
  providerId: string,
  botId: string
): Record<string, string> {
  if (!isPlainRecord(raw)) {
    throw new Error(`Memory provider "${providerId}" returned invalid bot secrets for "${botId}"`)
  }
  const secrets: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!key || typeof value !== 'string') {
      throw new Error(`Memory provider "${providerId}" returned invalid bot secrets for "${botId}"`)
    }
    secrets[key] = value
  }
  return secrets
}

function normalizeBotConfig(
  raw: unknown,
  providerId: string,
  botId: string
): Record<string, MemoryProviderConfigValue> {
  if (raw === undefined || raw === null) {
    return {}
  }
  if (!isPlainRecord(raw)) {
    throw new Error(
      `Memory provider "${providerId}" returned invalid bot configuration for "${botId}"`
    )
  }
  const config: Record<string, MemoryProviderConfigValue> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string' && typeof value !== 'boolean') {
      throw new Error(
        `Memory provider "${providerId}" returned invalid bot configuration for "${botId}"`
      )
    }
    config[key] = value
  }
  return config
}

export function classifyProvisionFailureMessage(message: string): MemoryProviderDiagnosisClass {
  if (/does not support automatic bot key provisioning/i.test(message)) {
    return 'missing_capability'
  }
  const classification = classifyMemoryProviderStatus({
    status: { ok: false, state: 'error', message },
    capabilitiesDeclared: true
  })
  if (
    classification === 'healthy' ||
    classification === 'unconfigured' ||
    classification === 'degraded'
  ) {
    return 'error'
  }
  return classification
}

export async function provisionBotForProvider(input: {
  context: RpcContext
  service: MemoryProviderService
  entry: RegisteredMemoryProviderEntry
  providerId: string
  bot: Bot
  skipIfInitialized: boolean
  scope: MemoryProviderProvisionScope
  callerAuth: MemoryProviderCallerAuth
  bindAuthorized?: boolean
  selection?: MemoryProviderProvisionAuthorization['selection']
}): Promise<ProvisionBotOutcome> {
  const { context, service, entry, providerId, bot, scope, callerAuth } = input
  const descriptor = entry.provider.descriptor
  if (!descriptor.capabilities.autoProvisionBotKey || !entry.provider.provisionBotKey) {
    throw new InvalidArgumentError(
      `Memory provider "${providerId}" does not support automatic bot key provisioning`
    )
  }
  const existingSecrets = await service.credentialStore.getBotSecretsInternal(bot.id, providerId)
  if (input.skipIfInitialized && Object.keys(existingSecrets).length > 0) {
    await (input.bindAuthorized
      ? bindAuthorizedBot(context, bot.id, providerId)
      : validateBotBinding(context, bot.id, providerId, scope, input.bindAuthorized))
    return { status: 'already_initialized', configuredKeys: Object.keys(existingSecrets) }
  }
  await preflightCredentialStorageForProvisioning({
    service,
    entry
  })
  const auth = await service.registry.resolveAuthFor(providerId, bot.id)
  const redaction = buildMemoryProviderRedactionOptions(entry, auth, Object.values(existingSecrets))
  const authorization: MemoryProviderProvisionAuthorization = {
    granted: true,
    operation: 'provisionBotKey',
    caller: callerAuth.caller,
    scope,
    providerId,
    botId: bot.id,
    ...(input.selection === 'explicitly_selected' ? { selection: input.selection } : {}),
    ...(callerAuth.callerBotId ? { callerBotId: callerAuth.callerBotId } : {})
  }
  const provision = entry.provider.provisionBotKey
  let provisionedRaw: unknown
  let provisionError: unknown
  provisionedRaw = await withTimeout(
    provision
      .call(entry.provider, {
        botId: bot.id,
        botName: bot.name,
        adminConfig: auth.adminConfig,
        adminSecrets: auth.adminSecrets,
        existingBotConfig: bot.externalMemory?.botConfig,
        authorization
      })
      .catch((error: unknown) => {
        provisionError = error
        return null
      }),
    Math.max(entry.retainTimeoutMs, 10_000),
    null
  )
  if (provisionError) {
    throw new Error(
      redactMemoryProviderSecrets(
        provisionError instanceof Error ? provisionError.message : String(provisionError),
        redaction
      )
    )
  }
  if (!provisionedRaw) {
    throw new Error(`Timed out provisioning bot key for "${bot.id}" on "${providerId}"`)
  }
  if (!isPlainRecord(provisionedRaw)) {
    throw new Error(
      `Memory provider "${providerId}" returned an invalid provisioning result for "${bot.id}"`
    )
  }
  const botSecrets = normalizeBotSecrets(provisionedRaw.botSecrets, providerId, bot.id)
  const botConfig = normalizeBotConfig(provisionedRaw.botConfig, providerId, bot.id)
  const safeConfig = stripSecretConfigFields(botConfig, descriptor.botConfigSchema)
  if (Object.keys(botSecrets).length === 0 && Object.keys(safeConfig).length === 0) {
    throw new Error(
      `Memory provider "${providerId}" returned no bot secrets or configuration for "${bot.id}"`
    )
  }
  const applied: { binding?: AppliedBotExternalMemory } = {}
  await context.runtime.bots.update(bot.id, (current) => {
    assertBotBindingAllowed({
      current,
      providerId,
      scope,
      bindAuthorized: input.bindAuthorized
    })
    assertUniquePerBotConfig({
      allBots: context.runtime.bots.list(),
      providerId,
      botId: bot.id,
      schema: descriptor.botConfigSchema,
      safeConfig
    })
    if (Object.keys(safeConfig).length === 0 && !input.bindAuthorized) {
      return null
    }
    const appliedMemory: NonNullable<Bot['externalMemory']> = {
      on: input.bindAuthorized ? true : (current.externalMemory?.on ?? false),
      providerId,
      ...(current.externalMemory?.autoInjectMode
        ? { autoInjectMode: current.externalMemory.autoInjectMode }
        : {}),
      ...(current.externalMemory?.linkedProjectKeys
        ? { linkedProjectKeys: current.externalMemory.linkedProjectKeys }
        : {}),
      botConfig: {
        ...current.externalMemory?.botConfig,
        ...safeConfig
      }
    }
    applied.binding = { previous: current.externalMemory ?? null, applied: appliedMemory }
    return { externalMemory: appliedMemory }
  })
  if (Object.keys(botSecrets).length > 0) {
    try {
      await service.credentialStore.setBotSecrets(bot.id, providerId, botSecrets)
    } catch (error) {
      if (applied.binding) {
        const { previous, applied: appliedMemory } = applied.binding
        await context.runtime.bots.update(bot.id, (current) =>
          sameExternalMemory(current.externalMemory, appliedMemory)
            ? { externalMemory: previous }
            : null
        )
      }
      throw new Error(
        redactMemoryProviderSecrets(
          error instanceof Error ? error.message : String(error),
          buildMemoryProviderRedactionOptions(entry, auth, [
            ...Object.values(existingSecrets),
            ...Object.values(botSecrets)
          ])
        )
      )
    }
  }
  advanceBotToolsEpoch(botHomeFolder(bot))
  return { status: 'provisioned', configuredKeys: Object.keys(botSecrets) }
}
