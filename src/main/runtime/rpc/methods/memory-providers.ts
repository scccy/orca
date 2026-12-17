import { MEMORY_PROVIDER_ADMIN_METHODS } from './memory-providers-admin'
import { MEMORY_PROVIDER_BOT_METHODS } from './memory-providers-bot'

export const MEMORY_PROVIDER_METHODS = [
  ...MEMORY_PROVIDER_ADMIN_METHODS,
  ...MEMORY_PROVIDER_BOT_METHODS
] as const
