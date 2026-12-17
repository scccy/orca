import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const SharedKnowledgeDocumentSchema = lazyZodSchema(() =>
  z.object({
    documentId: z.string().min(1),
    projectKey: z.string().min(1),
    kbId: z.string().min(1),
    title: z.string().min(1),
    content: z.string(),
    path: z.string().optional(),
    updatedAt: z.string().optional()
  })
)
export type SharedKnowledgeDocument = z.infer<typeof SharedKnowledgeDocumentSchema>

export const MemoryProviderPrBotAuthorizationSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    projectKey: z.string().min(1),
    grantedAt: z.number(),
    updatedAt: z.number().optional()
  })
)
export type MemoryProviderPrBotAuthorization = z.infer<
  typeof MemoryProviderPrBotAuthorizationSchema
>
