import * as z from 'zod'
import {
  MemoryProviderConfigValueSchema,
  type MemoryProviderConfigValue
} from '../../shared/memory-providers/memory-provider-schemas'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  MemoryProviderMigrationRecordSchema,
  type MemoryProviderMigrationMap
} from './memory-provider-migration-records'
import {
  MemoryProviderTakeoverSchema,
  type MemoryProviderGlobalTakeover
} from './memory-provider-takeover'

export const DEFAULT_DELEGATE_OPERATIONS = ['provisionBotKey', 'syncProjectKb', 'diagnose'] as const

const ProviderEntrySchema = lazyZodSchema(() =>
  z.object({
    enabled: z.boolean().optional(),
    adminConfig: z.record(z.string().min(1), MemoryProviderConfigValueSchema).optional()
  })
)

const DelegationSchema = lazyZodSchema(() =>
  z.object({
    delegateBotId: z.string().min(1).nullable(),
    allowedOperations: z.array(z.string().min(1)).optional(),
    updatedAt: z.number().optional()
  })
)

const PrBotAuthorizationSchema = lazyZodSchema(() =>
  z.object({
    projectKey: z.string().min(1),
    grantedAt: z.number(),
    updatedAt: z.number().optional()
  })
)

export const ConfigFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    providers: z.record(z.string().min(1), ProviderEntrySchema).optional(),
    delegation: DelegationSchema.optional(),
    prBots: z.record(z.string().min(1), PrBotAuthorizationSchema).optional(),
    takeover: MemoryProviderTakeoverSchema.optional(),
    migrations: z.record(z.string().min(1), MemoryProviderMigrationRecordSchema).optional()
  })
)

export type MemoryProviderDelegation = {
  delegateBotId: string | null
  allowedOperations: string[]
  updatedAt?: number
}

export type MemoryProviderPrBotAuthorization = {
  botId: string
  projectKey: string
  grantedAt: number
  updatedAt?: number
}

export type PersistedConfigFile = {
  version: 1
  providers: Record<
    string,
    { enabled?: boolean; adminConfig?: Record<string, MemoryProviderConfigValue> }
  >
  delegation?: MemoryProviderDelegation
  prBots?: Record<string, { projectKey: string; grantedAt: number; updatedAt?: number }>
  takeover?: MemoryProviderGlobalTakeover
  migrations?: MemoryProviderMigrationMap
}
