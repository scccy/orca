import { MEMORY_PROVIDER_ADMIN_METHODS } from './memory-providers-admin'
import { MEMORY_PROVIDER_BOT_METHODS } from './memory-providers-bot'
import { MEMORY_PROVIDER_MIGRATION_METHODS } from './memory-providers-migration'
import { MEMORY_PROVIDER_PR_BOT_METHODS } from './memory-providers-prbots'

export const MEMORY_PROVIDER_METHODS = [
  ...MEMORY_PROVIDER_ADMIN_METHODS,
  ...MEMORY_PROVIDER_BOT_METHODS,
  ...MEMORY_PROVIDER_PR_BOT_METHODS,
  ...MEMORY_PROVIDER_MIGRATION_METHODS
] as const
