import {
  MEMORY_PROVIDER_PR_BOT_ADMIN_METHODS,
  MEMORY_PROVIDER_PR_BOT_READ_METHODS
} from './memory-providers-prbots-admin'
import { MEMORY_PROVIDER_PR_BOT_DOCUMENT_METHODS } from './memory-providers-prbots-docs'
import { MEMORY_PROVIDER_PR_BOT_BINDING_METHODS } from './memory-providers-prbots-kb-bindings'

export { resolveKnowledgeAccess } from './memory-providers-prbots-support'

export const MEMORY_PROVIDER_PR_BOT_METHODS = [
  ...MEMORY_PROVIDER_PR_BOT_ADMIN_METHODS,
  ...MEMORY_PROVIDER_PR_BOT_READ_METHODS,
  ...MEMORY_PROVIDER_PR_BOT_DOCUMENT_METHODS,
  ...MEMORY_PROVIDER_PR_BOT_BINDING_METHODS
] as const
