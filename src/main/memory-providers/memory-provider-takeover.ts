import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export const MemoryProviderTakeoverSchema = lazyZodSchema(() =>
  z.object({
    active: z.boolean(),
    activatedAt: z.number().optional(),
    updatedAt: z.number().optional()
  })
)

export type MemoryProviderGlobalTakeover = {
  active: boolean
  activatedAt?: number
  updatedAt?: number
}

export function normalizeTakeover(
  takeover: MemoryProviderGlobalTakeover | undefined
): MemoryProviderGlobalTakeover {
  return {
    active: takeover?.active ?? false,
    ...(takeover?.activatedAt !== undefined ? { activatedAt: takeover.activatedAt } : {}),
    ...(takeover?.updatedAt !== undefined ? { updatedAt: takeover.updatedAt } : {})
  }
}

export function nextTakeover(active: boolean, now: number): MemoryProviderGlobalTakeover {
  return active
    ? { active: true, activatedAt: now, updatedAt: now }
    : { active: false, updatedAt: now }
}
