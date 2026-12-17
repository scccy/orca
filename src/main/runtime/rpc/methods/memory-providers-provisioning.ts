import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  classifyMemoryProviderStatus,
  redactMemoryProviderSecrets,
  type MemoryProviderDiagnosisClass,
  type MemoryProviderRedactionOptions
} from '../../../../shared/memory-providers/memory-provider-diagnostics'
import type {
  MemoryProviderProvisionAuthorization,
  MemoryProviderResolvedAuth
} from '../../../../shared/memory-providers/memory-provider-interface'
import {
  stripSecretConfigFields,
  type MemoryProviderConfigField,
  type MemoryProviderConfigValue
} from '../../../../shared/memory-providers/memory-provider-schemas'
import type { Bot } from '../../../../shared/bot-types'
import { botHomeFolder } from '../../../bots/bot-home'
import { advanceBotToolsEpoch } from '../../../bots/bot-tools-revision'
import type { RegisteredMemoryProviderEntry } from '../../../memory-providers/memory-provider-registry'
import type { MemoryProviderService } from '../../../memory-providers/memory-provider-service'
import { InvalidArgumentError, type RpcContext } from '../core'

export type MemoryProviderProvisionScope = 'single-bot' | 'authorized-bot-batch'

export type MemoryProviderCallerAuth = {
  caller: 'host-owner' | 'delegated-bot'
  callerBotId?: string
}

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

export function buildMemoryProviderRedactionOptions(
  entry: RegisteredMemoryProviderEntry,
  auth: Pick<MemoryProviderResolvedAuth, 'adminSecrets' | 'botSecrets'>,
  extraSecretValues: readonly (string | null | undefined)[] = []
): MemoryProviderRedactionOptions {
  const { adminConfigSchema, botConfigSchema } = entry.provider.descriptor
  const secretKeys = [...adminConfigSchema, ...botConfigSchema]
    .filter((field) => field.secret)
    .map((field) => field.key)
  const secretValues: string[] = []
  for (const record of [auth.adminSecrets, auth.botSecrets]) {
    for (const value of Object.values(record ?? {})) {
      if (typeof value === 'string') {
        secretValues.push(value)
      }
    }
  }
  for (const value of extraSecretValues) {
    if (typeof value === 'string') {
      secretValues.push(value)
    }
  }
  return {
    secretKeys,
    secretValues
  }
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

function assertUniquePerBotConfig(input: {
  allBots: readonly Bot[]
  providerId: string
  botId: string
  schema: readonly MemoryProviderConfigField[]
  safeConfig: Record<string, MemoryProviderConfigValue>
}): void {
  const uniqueFields = input.schema.filter((field) => field.uniquePerBot)
  for (const field of uniqueFields) {
    const value = input.safeConfig[field.key]
    if (value === undefined) {
      continue
    }
    for (const other of input.allBots) {
      if (other.id === input.botId) {
        continue
      }
      if (other.externalMemory?.providerId !== input.providerId) {
        continue
      }
      if (other.externalMemory.botConfig?.[field.key] === value) {
        throw new InvalidArgumentError(
          `Memory provider "${input.providerId}" returned a "${field.key}" value already bound to another bot`
        )
      }
    }
  }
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
  allBots: readonly Bot[]
  bindAuthorized?: boolean
  selection?: MemoryProviderProvisionAuthorization['selection']
}): Promise<ProvisionBotOutcome> {
  const { context, service, entry, providerId, bot, scope, callerAuth, allBots } = input
  const descriptor = entry.provider.descriptor
  if (!descriptor.capabilities.autoProvisionBotKey || !entry.provider.provisionBotKey) {
    throw new InvalidArgumentError(
      `Memory provider "${providerId}" does not support automatic bot key provisioning`
    )
  }
  const existingSecrets = await service.credentialStore.getBotSecretsInternal(bot.id, providerId)
  if (input.skipIfInitialized && Object.keys(existingSecrets).length > 0) {
    if (input.bindAuthorized) {
      await bindAuthorizedBot(context, bot.id, providerId)
    }
    return { status: 'already_initialized', configuredKeys: Object.keys(existingSecrets) }
  }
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
  assertUniquePerBotConfig({
    allBots,
    providerId,
    botId: bot.id,
    schema: descriptor.botConfigSchema,
    safeConfig
  })
  if (Object.keys(safeConfig).length > 0 || input.bindAuthorized) {
    await context.runtime.bots.update(bot.id, (current) => ({
      externalMemory: {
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
    }))
  }
  if (Object.keys(botSecrets).length > 0) {
    await service.credentialStore.setBotSecrets(bot.id, providerId, botSecrets)
  }
  advanceBotToolsEpoch(botHomeFolder(bot))
  return { status: 'provisioned', configuredKeys: Object.keys(botSecrets) }
}

async function bindAuthorizedBot(
  context: RpcContext,
  botId: string,
  providerId: string
): Promise<void> {
  const current = context.runtime.bots.list().find((entry) => entry.id === botId)
  if (current?.externalMemory?.on === true && current.externalMemory.providerId === providerId) {
    return
  }
  await context.runtime.bots.update(botId, (bot) => ({
    externalMemory: {
      on: true,
      providerId,
      ...(bot.externalMemory?.autoInjectMode
        ? { autoInjectMode: bot.externalMemory.autoInjectMode }
        : {}),
      ...(bot.externalMemory?.linkedProjectKeys
        ? { linkedProjectKeys: bot.externalMemory.linkedProjectKeys }
        : {}),
      ...(bot.externalMemory?.botConfig ? { botConfig: bot.externalMemory.botConfig } : {})
    }
  }))
}
