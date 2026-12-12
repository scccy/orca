import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginFieldDoc } from '../manifest/plugin-schema-field-docs'
import {
  MemoryProviderCapabilitiesSchema,
  MemoryProviderConfigFieldSchema,
  MemoryProviderDshConflictHooksSchema
} from '../../memory-providers/memory-provider-schemas'

/** First release that reads `contributes.memoryProviders`. */
export const PLUGIN_MEMORY_PROVIDERS_SINCE = '1.4.307'
const SINCE = PLUGIN_MEMORY_PROVIDERS_SINCE

export const PLUGIN_MEMORY_PROVIDER_LIMIT = 8
export const DEFAULT_MEMORY_RECALL_TIMEOUT_MS = 5_000
export const DEFAULT_MEMORY_RETAIN_TIMEOUT_MS = 15_000

export const pluginMemoryProviderContributionSchema = lazyZodSchema(() =>
  z
    .object({
      id: z
        .string()
        .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, 'lowercase letters, digits, ., _ or -')
        .meta(
          pluginFieldDoc('Unique memory provider identifier within this plugin.', SINCE, [
            'external-memory'
          ])
        ),
      name: safePluginDisplayText(z.string().min(1).max(120)).meta(
        pluginFieldDoc('Display name shown in Orca memory settings.', SINCE, ['External Memory'])
      ),
      summary: safePluginDisplayText(z.string().max(1000))
        .optional()
        .meta(pluginFieldDoc('Short description of the memory backend.', SINCE)),
      idleReapMs: z
        .number()
        .int()
        .min(0)
        .max(3_600_000)
        .optional()
        .meta(
          pluginFieldDoc(
            'Worker idle keep-alive duration in ms (0 keeps the worker resident while enabled).',
            SINCE
          )
        ),
      recallTimeoutMs: z
        .number()
        .int()
        .min(100)
        .max(60_000)
        .optional()
        .meta(pluginFieldDoc('Recall timeout budget in ms (defaults to 5000).', SINCE)),
      retainTimeoutMs: z
        .number()
        .int()
        .min(100)
        .max(120_000)
        .optional()
        .meta(pluginFieldDoc('Async retain timeout budget in ms (defaults to 15000).', SINCE)),
      capabilities: MemoryProviderCapabilitiesSchema.optional().meta(
        pluginFieldDoc('Declared provider capabilities.', SINCE)
      ),
      adminConfigSchema: z
        .array(MemoryProviderConfigFieldSchema)
        .max(64)
        .optional()
        .meta(pluginFieldDoc('Global admin configuration schema.', SINCE)),
      botConfigSchema: z
        .array(MemoryProviderConfigFieldSchema)
        .max(64)
        .optional()
        .meta(pluginFieldDoc('Per-bot configuration schema.', SINCE)),
      dshConflictHooks: MemoryProviderDshConflictHooksSchema.optional().meta(
        pluginFieldDoc(
          'Conflicting DSH plugin IDs / env flags suppressed when Orca manages memory.',
          SINCE
        )
      )
    })
    .strict()
    .meta({
      id: 'MemoryProviderContribution',
      description:
        'An external memory provider registered by the worker. Requires `main` and the `trusted-worker` execution profile.'
    })
)

export type PluginMemoryProviderContribution = z.infer<
  typeof pluginMemoryProviderContributionSchema
>
