import type { MemoryProviderRedactionOptions } from '../../../../shared/memory-providers/memory-provider-diagnostics'
import type { MemoryProviderResolvedAuth } from '../../../../shared/memory-providers/memory-provider-interface'
import type {
  MemoryProviderConfigField,
  MemoryProviderConfigValue
} from '../../../../shared/memory-providers/memory-provider-schemas'
import type { Bot } from '../../../../shared/bot-types'
import type { RegisteredMemoryProviderEntry } from '../../../memory-providers/memory-provider-registry'
import { InvalidArgumentError, type RpcContext } from '../core'

export type MemoryProviderProvisionScope = 'single-bot' | 'authorized-bot-batch'

export type MemoryProviderCallerAuth = {
  caller: 'host-owner' | 'delegated-bot'
  callerBotId?: string
}

export type AppliedBotExternalMemory = {
  previous: Bot['externalMemory'] | null
  applied: NonNullable<Bot['externalMemory']>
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

export function assertUniquePerBotConfig(input: {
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

export function assertBotBindingAllowed(input: {
  current: Bot
  providerId: string
  scope: MemoryProviderProvisionScope
  bindAuthorized?: boolean
}): void {
  const currentProviderId = input.current.externalMemory?.providerId
  if (input.scope === 'authorized-bot-batch' && !input.bindAuthorized) {
    if (!(input.current.externalMemory?.on === true && currentProviderId === input.providerId)) {
      throw new InvalidArgumentError(
        `Bots are not authorized for memory provider "${input.providerId}": ${input.current.id}`
      )
    }
    return
  }
  if (currentProviderId && currentProviderId !== input.providerId) {
    throw new InvalidArgumentError(`Bots are bound to another memory provider: ${input.current.id}`)
  }
}

function sameConfig(
  a?: Record<string, MemoryProviderConfigValue>,
  b?: Record<string, MemoryProviderConfigValue>
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

export function sameExternalMemory(a: Bot['externalMemory'], b: Bot['externalMemory']): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return (
    a.on === b.on &&
    a.providerId === b.providerId &&
    a.autoInjectMode === b.autoInjectMode &&
    JSON.stringify(a.linkedProjectKeys ?? null) === JSON.stringify(b.linkedProjectKeys ?? null) &&
    sameConfig(a.botConfig, b.botConfig)
  )
}

export async function validateBotBinding(
  context: RpcContext,
  botId: string,
  providerId: string,
  scope: MemoryProviderProvisionScope,
  bindAuthorized?: boolean
): Promise<void> {
  await context.runtime.bots.update(botId, (current) => {
    assertBotBindingAllowed({ current, providerId, scope, bindAuthorized })
    return null
  })
}

export async function bindAuthorizedBot(
  context: RpcContext,
  botId: string,
  providerId: string
): Promise<void> {
  await context.runtime.bots.update(botId, (bot) => {
    assertBotBindingAllowed({
      current: bot,
      providerId,
      scope: 'authorized-bot-batch',
      bindAuthorized: true
    })
    if (bot.externalMemory?.on === true && bot.externalMemory.providerId === providerId) {
      return null
    }
    return {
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
    }
  })
}
