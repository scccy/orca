import type { Translate } from '@/i18n/use-translate'
import type {
  MemoryProviderGlobalTakeoverBotReadiness,
  MemoryProviderMigrationBotResult,
  MemoryProviderMigrationFailureKind,
  MemoryProviderMigrationPreviewBot,
  MemoryProviderWorkerState
} from '../../../../../shared/memory-providers'

export function workerStateBadgeInfo(
  state: MemoryProviderWorkerState,
  t: Translate
): {
  variant: 'success' | 'warning' | 'compactMuted' | 'destructive'
  label: string
  code: string
} {
  switch (state) {
    case 'running':
      return {
        variant: 'success',
        label: t('settings.memory.workerState.running', 'Running'),
        code: state
      }
    case 'inactive':
      return {
        variant: 'compactMuted',
        label: t('settings.memory.workerState.inactive', 'Not running'),
        code: state
      }
    case 'restarting':
      return {
        variant: 'warning',
        label: t('settings.memory.workerState.restarting', 'Restarting'),
        code: state
      }
    case 'errored':
      return {
        variant: 'destructive',
        label: t('settings.memory.workerState.errored', 'Error'),
        code: state
      }
    case 'builtin':
      return {
        variant: 'compactMuted',
        label: t('settings.memory.workerState.builtin', 'Built-in'),
        code: state
      }
  }
}

export function migrationPreviewStatusBadgeInfo(
  status: MemoryProviderMigrationPreviewBot['status'],
  t: Translate
): { variant: 'success' | 'warning' | 'compactMuted'; label: string; code: string } {
  switch (status) {
    case 'ready':
      return {
        variant: 'success',
        label: t('settings.memory.migrationBotStatus.ready', 'Ready'),
        code: status
      }
    case 'blocked':
      return {
        variant: 'warning',
        label: t('settings.memory.migrationBotStatus.blocked', 'Blocked'),
        code: status
      }
    case 'already_migrated':
      return {
        variant: 'compactMuted',
        label: t('settings.memory.migrationBotStatus.alreadyMigrated', 'Already migrated'),
        code: status
      }
  }
}

export function migrationResultStatusBadgeInfo(
  status: MemoryProviderMigrationBotResult['status'],
  t: Translate
): {
  variant: 'success' | 'warning' | 'compactMuted' | 'destructive'
  label: string
  code: string
} {
  switch (status) {
    case 'migrated':
      return {
        variant: 'success',
        label: t('settings.memory.migrationResultStatus.migrated', 'Migrated'),
        code: status
      }
    case 'already_migrated':
      return {
        variant: 'compactMuted',
        label: t('settings.memory.migrationResultStatus.alreadyMigrated', 'Already migrated'),
        code: status
      }
    case 'failed':
      return {
        variant: 'destructive',
        label: t('settings.memory.migrationResultStatus.failed', 'Failed'),
        code: status
      }
    case 'skipped':
      return {
        variant: 'compactMuted',
        label: t('settings.memory.migrationResultStatus.skipped', 'Skipped'),
        code: status
      }
  }
}

export function migrationFailureKindLabel(
  failureKind: MemoryProviderMigrationFailureKind,
  t: Translate
): { label: string; code: string } {
  switch (failureKind) {
    case 'unreachable':
      return {
        label: t('settings.memory.migrationFailureKind.unreachable', 'Service unreachable'),
        code: failureKind
      }
    case 'invalid_credentials':
      return {
        label: t('settings.memory.migrationFailureKind.invalidCredentials', 'Invalid credentials'),
        code: failureKind
      }
    case 'missing_capability':
      return {
        label: t(
          'settings.memory.migrationFailureKind.missingCapability',
          'Required capability not declared'
        ),
        code: failureKind
      }
    case 'stale_preview':
      return {
        label: t(
          'settings.memory.migrationFailureKind.stalePreview',
          'Preview is stale; preview again'
        ),
        code: failureKind
      }
    case 'expired_preview':
      return {
        label: t(
          'settings.memory.migrationFailureKind.expiredPreview',
          'Preview expired; preview again'
        ),
        code: failureKind
      }
    case 'not_authorized':
      return {
        label: t('settings.memory.migrationFailureKind.notAuthorized', 'Not authorized'),
        code: failureKind
      }
    case 'unsupported':
      return {
        label: t(
          'settings.memory.migrationFailureKind.unsupported',
          'Not supported by this plugin'
        ),
        code: failureKind
      }
    case 'provider_disabled':
      return {
        label: t('settings.memory.migrationFailureKind.providerDisabled', 'Plugin disabled'),
        code: failureKind
      }
    case 'no_source':
      return {
        label: t('settings.memory.migrationFailureKind.noSource', 'No native memory to migrate'),
        code: failureKind
      }
    case 'source_unreadable':
      return {
        label: t(
          'settings.memory.migrationFailureKind.sourceUnreadable',
          'Source memory unreadable'
        ),
        code: failureKind
      }
    case 'provider_error':
      return {
        label: t('settings.memory.migrationFailureKind.providerError', 'Plugin returned an error'),
        code: failureKind
      }
    case 'recall_unverified':
      return {
        label: t('settings.memory.migrationFailureKind.recallUnverified', 'Recall not verified'),
        code: failureKind
      }
  }
}

export function migrationStateLabel(
  migration: MemoryProviderGlobalTakeoverBotReadiness['migration'],
  t: Translate
): { label: string; code: string } {
  switch (migration) {
    case 'none':
      return {
        label: t('settings.memory.migrationState.none', 'not migrated'),
        code: migration
      }
    case 'previewed':
      return {
        label: t('settings.memory.migrationState.previewed', 'previewed'),
        code: migration
      }
    case 'completed':
      return {
        label: t('settings.memory.migrationState.completed', 'completed'),
        code: migration
      }
    case 'failed':
      return {
        label: t('settings.memory.migrationState.failed', 'failed'),
        code: migration
      }
    case 'cancelled':
      return {
        label: t('settings.memory.migrationState.cancelled', 'cancelled'),
        code: migration
      }
  }
}

export function blockerInfo(blocker: string, t: Translate): { label: string; code: string } {
  const separator = blocker.indexOf(':')
  const base = separator === -1 ? blocker : blocker.slice(0, separator)
  const detail = separator === -1 ? '' : blocker.slice(separator + 1)
  const keyed = (key: string, fallback: string, options?: Record<string, string>): string =>
    t(`settings.memory.blocker.${key}`, fallback, options)
  switch (base) {
    case 'no_bots':
      return { label: keyed('noBots', 'No bots on this host yet'), code: blocker }
    case 'not_authorized':
      return { label: keyed('notAuthorized', 'Not authorized'), code: blocker }
    case 'provider_not_installed':
      return { label: keyed('providerNotInstalled', 'Memory plugin not installed'), code: blocker }
    case 'provider_disabled':
      return { label: keyed('providerDisabled', 'Memory plugin disabled'), code: blocker }
    case 'missing_recall':
      return { label: keyed('missingRecall', 'Plugin does not support recall'), code: blocker }
    case 'missing_write':
      return { label: keyed('missingWrite', 'Plugin does not support write'), code: blocker }
    case 'missing_session_mcp':
      return { label: keyed('missingSessionMcp', 'Session MCP is unavailable'), code: blocker }
    case 'missing_admin_secret':
      return {
        label: keyed('missingAdminSecret', 'Missing admin secret: {{key}}', { key: detail }),
        code: blocker
      }
    case 'missing_admin_config':
      return {
        label: keyed('missingAdminConfig', 'Missing admin config: {{key}}', { key: detail }),
        code: blocker
      }
    case 'missing_bot_secret':
      return {
        label: keyed('missingBotSecret', 'Missing bot secret: {{key}}', { key: detail }),
        code: blocker
      }
    case 'missing_bot_config':
      return {
        label: keyed('missingBotConfig', 'Missing bot config: {{key}}', { key: detail }),
        code: blocker
      }
    case 'migration_incomplete':
      return { label: keyed('migrationIncomplete', 'Migration is incomplete'), code: blocker }
    case 'source_unreadable':
      return { label: keyed('sourceUnreadable', 'Source memory is unreadable'), code: blocker }
    case 'no_source':
      return { label: keyed('noSource', 'No native memory to migrate'), code: blocker }
    case 'migration_in_progress':
      return {
        label: keyed('migrationInProgress', 'Migration is already in progress'),
        code: blocker
      }
    case 'migration_state_conflict':
      return {
        label: keyed(
          'migrationStateConflict',
          'Migration state conflict; preview again to continue'
        ),
        code: blocker
      }
    default:
      return { label: blocker, code: blocker }
  }
}
