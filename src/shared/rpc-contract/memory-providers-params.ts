import * as z from 'zod'
import {
  MemoryProviderConfigValueSchema,
  MemorySessionRoleSchema
} from '../memory-providers/memory-provider-schemas'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const MemoryProvidersListParams = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1).optional()
  })
)

export const MemoryProvidersSetEnabledParams = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    enabled: z.boolean()
  })
)

export const MemoryProvidersUpdateAdminConfigParams = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    adminConfig: z.record(z.string().min(1), MemoryProviderConfigValueSchema).optional(),
    secrets: z.record(z.string().min(1), z.string().nullable()).optional()
  })
)

export const MemoryProvidersSetDelegationParams = lazyZodSchema(() =>
  z.object({
    delegateBotId: z.string().min(1).nullable(),
    allowedOperations: z.array(z.string().min(1)).optional()
  })
)

export const MemoryProvidersDiagnoseParams = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    botId: z.string().min(1).optional(),
    callerSessionId: z.string().min(1).optional(),
    actingBotId: z.string().min(1).optional()
  })
)

export const MemoryProvidersDescribeBotScopesParams = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    providerId: z.string().min(1).optional(),
    projectKey: z.string().min(1).optional(),
    workspaceId: z.string().min(1).optional(),
    sessionRole: MemorySessionRoleSchema.optional()
  })
)

export const MemoryProvidersDispatchToolsParams = lazyZodSchema(() =>
  z
    .object({
      dispatchId: z.string().min(1)
    })
    .strict()
)

export const MemoryProvidersProvisionBotKeyParams = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    providerId: z.string().min(1).optional(),
    rotate: z.boolean().optional(),
    callerSessionId: z.string().min(1).optional(),
    actingBotId: z.string().min(1).optional()
  })
)

export const MemoryProvidersInitializeAuthorizedBotsParams = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    botIds: z.array(z.string().min(1)).min(1).max(500).optional(),
    selectedBotIds: z.array(z.string().min(1)).min(1).max(500).optional(),
    rotate: z.boolean().optional()
  })
)

export const MemoryProvidersPreviewMigrationParams = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    botIds: z.array(z.string().min(1)).min(1).max(100)
  })
)

export const MemoryProvidersConfirmMigrationParams = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    confirm: z.literal(true),
    bots: z
      .array(
        z.object({
          botId: z.string().min(1),
          previewToken: z.string().min(1)
        })
      )
      .min(1)
      .max(100)
  })
)

export const MemoryProvidersCancelMigrationParams = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    botIds: z.array(z.string().min(1)).min(1).max(100).optional()
  })
)

export const MemoryProvidersSetGlobalTakeoverParams = lazyZodSchema(() =>
  z.object({
    enabled: z.boolean(),
    confirm: z.boolean()
  })
)

export const MemoryProvidersUpdateBotSecretsParams = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    providerId: z.string().min(1).optional(),
    secrets: z.record(z.string().min(1), z.string().nullable())
  })
)

export const MemoryProvidersListProjectKbsParams = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    botId: z.string().min(1).optional(),
    projectKey: z.string().min(1).optional(),
    callerSessionId: z.string().min(1).optional(),
    actingBotId: z.string().min(1).optional()
  })
)

export const MemoryProvidersSyncProjectKbParams = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    botId: z.string().min(1).optional(),
    projectKey: z.string().min(1).optional(),
    directory: z.string().min(1).optional(),
    projectName: z.string().min(1).optional(),
    forceReindex: z.boolean().optional(),
    linkBot: z.boolean().optional(),
    callerSessionId: z.string().min(1).optional(),
    actingBotId: z.string().min(1).optional()
  })
)

export const MemoryProvidersListFieldOptionsParams = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    fieldKey: z.string().min(1),
    botId: z.string().min(1).optional()
  })
)

export const MemoryProvidersTestRecallParams = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    query: z.string().min(1),
    providerId: z.string().min(1).optional(),
    workspaceId: z.string().min(1).optional(),
    projectKey: z.string().min(1).optional(),
    mode: z.enum(['auto', 'manual', 'deep']).optional(),
    limit: z.number().int().positive().max(100).optional()
  })
)

const callerFields = () => ({
  callerSessionId: z.string().min(1).optional(),
  actingBotId: z.string().min(1).optional()
})

export const MemoryProvidersListPrBotsParams = lazyZodSchema(() => z.object({}))

export const MemoryProvidersGrantPrBotProjectParams = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    projectKey: z.string().min(1)
  })
)

export const MemoryProvidersRevokePrBotProjectParams = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    projectKey: z.string().min(1).optional()
  })
)

const knowledgeTargetFields = () => ({
  providerId: z.string().min(1),
  botId: z.string().min(1).optional(),
  projectKey: z.string().min(1).optional(),
  kbId: z.string().min(1).optional(),
  ...callerFields()
})

export const MemoryProvidersListProjectDocumentsParams = lazyZodSchema(() =>
  z.object({
    ...knowledgeTargetFields(),
    query: z.string().optional()
  })
)

export const MemoryProvidersCreateProjectKbParams = lazyZodSchema(() =>
  z.object({
    providerId: z.string().min(1),
    botId: z.string().min(1).optional(),
    projectKey: z.string().min(1).optional(),
    projectName: z.string().min(1).max(200).optional(),
    ...callerFields()
  })
)

export const MemoryProvidersGetProjectDocumentParams = lazyZodSchema(() =>
  z.object({
    ...knowledgeTargetFields(),
    documentId: z.string().min(1)
  })
)

export const MemoryProvidersCreateProjectDocumentParams = lazyZodSchema(() =>
  z.object({
    ...knowledgeTargetFields(),
    title: z.string().min(1).max(500),
    content: z.string().max(2_000_000),
    path: z.string().min(1).max(2_000).optional()
  })
)

export const MemoryProvidersUpdateProjectDocumentParams = lazyZodSchema(() =>
  z.object({
    ...knowledgeTargetFields(),
    documentId: z.string().min(1),
    title: z.string().min(1).max(500).optional(),
    content: z.string().max(2_000_000).optional(),
    path: z.string().min(1).max(2_000).optional()
  })
)

export const MemoryProvidersDeleteProjectDocumentParams = lazyZodSchema(() =>
  z.object({
    ...knowledgeTargetFields(),
    documentId: z.string().min(1)
  })
)

export const MemoryProvidersDeleteProjectKbParams = lazyZodSchema(() =>
  z.object(knowledgeTargetFields())
)

export const MemoryProvidersBindProjectKbParams = lazyZodSchema(() =>
  z.object({
    ...knowledgeTargetFields(),
    permission: z.enum(['ro', 'rw']).optional(),
    expectedBankId: z.string().min(1).optional()
  })
)

export const MemoryProvidersUnbindProjectKbParams = lazyZodSchema(() =>
  z.object({
    ...knowledgeTargetFields(),
    expectedBankId: z.string().min(1).optional()
  })
)
