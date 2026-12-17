import type { Translate } from '@/i18n/use-translate'
import {
  stripSecretConfigFields,
  type MemoryAutoInjectMode,
  type MemoryProviderCapabilities,
  type MemoryProviderConfigField,
  type MemoryProviderConfigValue,
  type MemoryProviderDiagnosisClass,
  type MemoryProviderInitializeBotStatus,
  type MemoryProviderStatus,
  type MemoryScopeBindingPermission
} from '../../../../../shared/memory-providers'

export type CapabilityBadgeItem = {
  key: string
  label: string
}

export function listProviderCapabilityBadges(
  capabilities: MemoryProviderCapabilities,
  t: Translate
): CapabilityBadgeItem[] {
  const labels: Record<string, string> = {
    autoInject: t('settings.memory.capability.autoInject', 'Auto-inject'),
    autoRetain: t('settings.memory.capability.autoRetain', 'Auto-retain'),
    sharedKnowledgeBase: t('settings.memory.capability.sharedKnowledgeBase', 'Shared KB'),
    autoProvisionBotKey: t('settings.memory.capability.autoProvisionBotKey', 'Auto-provision key'),
    hierarchicalRead: t('settings.memory.capability.hierarchicalRead', 'Hierarchical read'),
    uriGuard: t('settings.memory.capability.uriGuard', 'URI guard'),
    deepReflect: t('settings.memory.capability.deepReflect', 'Deep reflect'),
    managedPages: t('settings.memory.capability.managedPages', 'Managed pages'),
    nativeAclIsolation: t('settings.memory.capability.nativeAclIsolation', 'Native ACL'),
    degradedFallback: t('settings.memory.capability.degradedFallback', 'Degraded fallback'),
    nativeMemoryMigration: t(
      'settings.memory.capability.nativeMemoryMigration',
      'Native memory migration'
    )
  }
  const badges: CapabilityBadgeItem[] = []
  for (const [key, enabled] of Object.entries(capabilities)) {
    if (enabled === true) {
      badges.push({ key, label: labels[key] ?? key })
    }
  }
  return badges
}

export function scopePermissionBadgeInfo(
  permission: MemoryScopeBindingPermission,
  t: Translate
): { variant: 'success' | 'compactOutline' | 'warning' | 'compactMuted'; label: string } {
  switch (permission) {
    case 'rw':
      return { variant: 'success', label: t('settings.memory.scopePermission.rw', 'RW') }
    case 'ro':
      return { variant: 'compactOutline', label: t('settings.memory.scopePermission.ro', 'RO') }
    case 'local':
      return { variant: 'warning', label: t('settings.memory.scopePermission.local', 'Local') }
    case 'none':
      return { variant: 'compactMuted', label: t('settings.memory.scopePermission.none', 'None') }
  }
}

export function providerStatusBadgeInfo(
  state: MemoryProviderStatus['state'],
  t: Translate
): { variant: 'success' | 'warning' | 'compactMuted' | 'destructive'; label: string } {
  switch (state) {
    case 'connected':
      return {
        variant: 'success',
        label: t('settings.memory.status.connected', 'Connected')
      }
    case 'degraded':
      return {
        variant: 'warning',
        label: t('settings.memory.status.degraded', 'Degraded')
      }
    case 'unconfigured':
      return {
        variant: 'compactMuted',
        label: t('settings.memory.status.unconfigured', 'Unconfigured')
      }
    case 'error':
      return {
        variant: 'destructive',
        label: t('settings.memory.status.error', 'Error')
      }
  }
}

export function autoInjectModeLabel(mode: MemoryAutoInjectMode, t: Translate): string {
  switch (mode) {
    case 'auto':
      return t('settings.memory.autoInject.auto', 'Auto')
    case 'manual':
      return t('settings.memory.autoInject.manual', 'Manual')
    case 'deep':
      return t('settings.memory.autoInject.deep', 'Deep')
  }
}

export function providerDiagnosisBadgeInfo(
  classification: MemoryProviderDiagnosisClass,
  t: Translate
): { variant: 'success' | 'warning' | 'compactMuted' | 'destructive'; label: string } {
  switch (classification) {
    case 'healthy':
      return { variant: 'success', label: t('settings.memory.diagnosisClass.healthy', 'Healthy') }
    case 'unreachable':
      return {
        variant: 'destructive',
        label: t('settings.memory.diagnosisClass.unreachable', 'Service unreachable')
      }
    case 'invalid_credentials':
      return {
        variant: 'destructive',
        label: t('settings.memory.diagnosisClass.invalidCredentials', 'Invalid credentials')
      }
    case 'missing_capability':
      return {
        variant: 'warning',
        label: t(
          'settings.memory.diagnosisClass.missingCapability',
          'Legacy plugin (capabilities not declared)'
        )
      }
    case 'unconfigured':
      return {
        variant: 'compactMuted',
        label: t('settings.memory.diagnosisClass.unconfigured', 'Not configured')
      }
    case 'degraded':
      return {
        variant: 'warning',
        label: t('settings.memory.diagnosisClass.degraded', 'Degraded')
      }
    case 'error':
      return { variant: 'destructive', label: t('settings.memory.diagnosisClass.error', 'Error') }
  }
}

export function initStatusBadgeInfo(
  status: MemoryProviderInitializeBotStatus,
  t: Translate
): { variant: 'success' | 'compactMuted' | 'destructive'; label: string } {
  switch (status) {
    case 'provisioned':
      return {
        variant: 'success',
        label: t('settings.memory.initStatus.provisioned', 'Initialized')
      }
    case 'already_initialized':
      return {
        variant: 'compactMuted',
        label: t('settings.memory.initStatus.alreadyInitialized', 'Already initialized')
      }
    case 'failed':
      return { variant: 'destructive', label: t('settings.memory.initStatus.failed', 'Failed') }
  }
}

export function initialSchemaValues(
  schema: readonly MemoryProviderConfigField[],
  savedValues: Readonly<Record<string, MemoryProviderConfigValue>> | undefined
): Record<string, MemoryProviderConfigValue> {
  const safeSaved = stripSecretConfigFields(savedValues, schema)
  const initial: Record<string, MemoryProviderConfigValue> = {}
  for (const field of schema) {
    if (field.secret) {
      continue
    }
    const saved = safeSaved[field.key]
    if (saved !== undefined) {
      initial[field.key] = saved
    } else if (field.defaultValue !== undefined) {
      initial[field.key] = field.defaultValue
    } else if (field.type === 'boolean') {
      initial[field.key] = false
    } else {
      initial[field.key] = ''
    }
  }
  return initial
}

export function validateSchemaFields(
  schema: readonly MemoryProviderConfigField[],
  values: Readonly<Record<string, MemoryProviderConfigValue>>,
  secretConfigured: Readonly<Record<string, boolean>> | undefined,
  secretDrafts: Readonly<Record<string, string>>,
  clearedSecrets: Readonly<Record<string, boolean>>,
  t: Translate
): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const field of schema) {
    if (field.secret) {
      const draft = (secretDrafts[field.key] ?? '').trim()
      const alreadySet = Boolean(secretConfigured?.[field.key]) && !clearedSecrets[field.key]
      if (field.required && !draft && !alreadySet) {
        errors[field.key] = t('settings.memory.fieldRequired', '{{label}} is required.', {
          label: field.label
        })
      }
      continue
    }
    const raw = values[field.key]
    if (field.type === 'boolean') {
      continue
    }
    const text = typeof raw === 'string' ? raw.trim() : ''
    if (field.required && text.length === 0) {
      errors[field.key] = t('settings.memory.fieldRequired', '{{label}} is required.', {
        label: field.label
      })
      continue
    }
    if (field.type === 'url' && text.length > 0) {
      try {
        new URL(text)
      } catch {
        errors[field.key] = t('settings.memory.invalidUrl', 'Enter a valid URL.')
      }
    }
  }
  return errors
}

export function buildSchemaSavePayload(
  schema: readonly MemoryProviderConfigField[],
  values: Readonly<Record<string, MemoryProviderConfigValue>>,
  secretDrafts: Readonly<Record<string, string>>,
  clearedSecrets: Readonly<Record<string, boolean>>,
  savedValues?: Readonly<Record<string, MemoryProviderConfigValue>>
): {
  config: Record<string, MemoryProviderConfigValue>
  secrets: Record<string, string | null>
} {
  const config: Record<string, MemoryProviderConfigValue> = {}
  const secrets: Record<string, string | null> = {}

  for (const field of schema) {
    if (field.secret) {
      const draft = (secretDrafts[field.key] ?? '').trim()
      if (draft.length > 0) {
        secrets[field.key] = draft
      } else if (clearedSecrets[field.key]) {
        secrets[field.key] = null
      }
      continue
    }
    const value = values[field.key]
    if (field.type === 'boolean') {
      config[field.key] = Boolean(value)
    } else if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed.length > 0 || field.required || savedValues?.[field.key] !== undefined) {
        config[field.key] = trimmed
      }
    }
  }

  return { config: stripSecretConfigFields(config, schema), secrets }
}

export async function runWithFinally(
  task: () => Promise<void>,
  onFinally: () => void
): Promise<void> {
  try {
    await task()
  } finally {
    onFinally()
  }
}
