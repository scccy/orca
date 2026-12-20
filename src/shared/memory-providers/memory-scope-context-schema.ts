import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const MEMORY_SCOPE_PERMISSIONS = ['rw', 'ro', 'none'] as const
export type MemoryScopePermission = (typeof MEMORY_SCOPE_PERMISSIONS)[number]

export const MEMORY_SCOPE_BINDING_PERMISSIONS = ['rw', 'ro', 'local', 'none'] as const
export type MemoryScopeBindingPermission = (typeof MEMORY_SCOPE_BINDING_PERMISSIONS)[number]

export const MEMORY_SESSION_ROLES = [
  'bot-chat',
  'worker-dispatch',
  'look-around',
  'tidy-up'
] as const
export const MemorySessionRoleSchema = lazyZodSchema(() => z.enum(MEMORY_SESSION_ROLES))
export type MemorySessionRole = (typeof MEMORY_SESSION_ROLES)[number]

export const MEMORY_AUTO_INJECT_MODES = ['auto', 'manual', 'deep'] as const
export type MemoryAutoInjectMode = (typeof MEMORY_AUTO_INJECT_MODES)[number]

export const MEMORY_SCOPE_CALLER_KINDS = ['worker', 'bot', 'user'] as const
export type MemoryScopeCallerKind = (typeof MEMORY_SCOPE_CALLER_KINDS)[number]

export const MEMORY_CHAT_VISIBILITIES = [
  'private-home',
  'shared-channel',
  'non-owner',
  'unknown'
] as const
export type MemoryChatVisibility = (typeof MEMORY_CHAT_VISIBILITIES)[number]

export const MemoryChatVisibilitySchema = lazyZodSchema(() => z.enum(MEMORY_CHAT_VISIBILITIES))

export const MemoryScopePermissionsSchema = lazyZodSchema(() =>
  z.object({
    botPrivate: z.enum(MEMORY_SCOPE_PERMISSIONS),
    botProject: z.enum(MEMORY_SCOPE_PERMISSIONS),
    projectShared: z.enum(MEMORY_SCOPE_PERMISSIONS),
    sessionScratch: z.enum(MEMORY_SCOPE_PERMISSIONS)
  })
)
export type MemoryScopePermissions = z.infer<typeof MemoryScopePermissionsSchema>

export const MemoryScopeCallerSchema = lazyZodSchema(() =>
  z.object({
    kind: z.enum(MEMORY_SCOPE_CALLER_KINDS),
    id: z.string().min(1)
  })
)
export type MemoryScopeCaller = z.infer<typeof MemoryScopeCallerSchema>

export const MemoryScopeContextSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    botName: z.string().min(1),
    actorId: z.string().min(1),
    projectKey: z.string().min(1).optional(),
    projectName: z.string().min(1).optional(),
    repoRoot: z.string().min(1).optional(),
    worktreeId: z.string().min(1).optional(),
    isMainWorktree: z.boolean().optional(),
    branch: z.string().min(1).optional(),
    runId: z.string().min(1).optional(),
    dispatchId: z.string().min(1).optional(),
    caller: MemoryScopeCallerSchema.optional(),
    chatVisibility: MemoryChatVisibilitySchema.optional(),
    isSharedChannel: z.boolean().optional(),
    externalWorkspaceId: z.string().min(1).optional(),
    externalChannelId: z.string().min(1).optional(),
    requesterId: z.string().min(1).optional(),
    isOwnerRequester: z.boolean().optional(),
    sessionId: z.string().min(1),
    lineageRootId: z.string().min(1),
    sessionRole: z.enum(MEMORY_SESSION_ROLES),
    permissions: MemoryScopePermissionsSchema
  })
)
export type MemoryScopeContext = z.infer<typeof MemoryScopeContextSchema>

export const MemoryScopeBindingSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    permission: z.enum(MEMORY_SCOPE_BINDING_PERMISSIONS),
    location: z.string(),
    description: z.string()
  })
)
export type MemoryScopeBinding = z.infer<typeof MemoryScopeBindingSchema>
