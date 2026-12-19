import { CheckCircle2, KeyRound, Stethoscope } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { updateMemoryProviderAdminConfig } from '@/runtime/memory-providers/memory-providers-client'
import type { PublicMemoryProviderInfo } from '../../../../../../shared/memory-providers'
import { listProviderCapabilityBadges } from '../memory-provider-presentation'
import { MemoryProviderSchemaForm } from '../MemoryProviderSchemaForm'
import type { MemoryV2Data } from './use-memory-v2-data'
import { MemoryPluginLogo } from './memory-v2-arts'
import { V2Details, V2Info, V2Panel, V2Tag } from './memory-v2-ui'

export function PluginPanel({
  data,
  provider,
  takeoverActive,
  readyCount,
  pendingCount,
  busyToggle,
  adminEditorId,
  setAdminEditorId,
  onToggleEnabled,
  onDiagnose,
  onOpenBotsPage
}: {
  data: MemoryV2Data
  provider: PublicMemoryProviderInfo
  takeoverActive: boolean
  readyCount: number
  pendingCount: number
  busyToggle: boolean
  adminEditorId: string | null
  setAdminEditorId: (updater: string | null | ((current: string | null) => string | null)) => void
  onToggleEnabled: (next: boolean) => void
  onDiagnose: () => void
  onOpenBotsPage: (openConnect?: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const descriptor = provider.descriptor
  const capabilityItems = listProviderCapabilityBadges(descriptor.capabilities, t)
  const hasAdminSchema = descriptor.adminConfigSchema.length > 0
  const adminConfigured = provider.adminSecretConfigured
  return (
    <V2Panel className="mb-3.5 overflow-hidden" data-testid={`v2-plugin-panel-${descriptor.id}`}>
      <section>
        <div className="flex flex-wrap items-start gap-3.5 px-5 pt-4 pb-3">
          <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-[12px] bg-ai-action-accent/10 v2-accent-ink">
            <MemoryPluginLogo size={28} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[15px] leading-5 font-semibold text-foreground">
                {descriptor.name}
              </h3>
              <span className="rounded-md border border-border bg-muted/60 px-1.5 py-px font-mono text-[11px] text-muted-foreground">
                v{descriptor.version}
              </span>
              <V2Tag tone={provider.enabled ? 'ok' : 'neutral'}>
                {provider.enabled
                  ? t('settings.memory.pluginEnabled', 'Enabled')
                  : t('settings.memory.pluginDisabled', 'Disabled')}
              </V2Tag>
            </div>
            <p className="mt-1 text-[12.5px] leading-5 text-muted-foreground">
              {descriptor.summary ||
                t('settings.memory.v2.noPluginSummary', 'External memory service plugin')}
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-testid={`v2-plugin-diagnose-${descriptor.id}`}
              onClick={onDiagnose}
            >
              <Stethoscope className="size-3.5" />
              {t('settings.memory.diagnoseAction', 'Diagnose')}
            </Button>
            <Switch
              checked={provider.enabled}
              disabled={takeoverActive || busyToggle}
              aria-label={t('settings.memory.pluginEnabled', 'Enabled')}
              onCheckedChange={onToggleEnabled}
            />
          </div>
        </div>

        {takeoverActive ? (
          <div className="px-5 pb-3">
            <V2Info tone="warn">
              {t(
                'settings.memory.v2.pluginTakeoverWarning',
                'The plugin cannot be disabled during global takeover. Restore per-bot configuration in Global settings first.'
              )}
            </V2Info>
          </div>
        ) : null}

        <div className="divide-y divide-border border-t border-border">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
            <div className="min-w-0">
              <p className="text-[13px] leading-5 font-medium text-foreground">
                {t('settings.memory.v2.pluginBotsLineTitle', 'Bot connections')}
              </p>
              <p className="mt-0.5 text-[12.5px] leading-5 text-muted-foreground">
                {!provider.enabled
                  ? t(
                      'settings.memory.v2.pluginBotsDisabledLine',
                      'The plugin is disabled; existing authorization is preserved.'
                    )
                  : t(
                      'settings.memory.v2.pluginBotsReadyLine',
                      '{{total}} bots ready, {{pending}} pending.',
                      { total: readyCount, pending: pendingCount }
                    )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {provider.enabled && pendingCount > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onOpenBotsPage(true)}
                >
                  {t('settings.memory.v2.connectBotsAction', 'Connect bots')}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="theme-accent-link"
                  size="xs"
                  onClick={() => onOpenBotsPage(false)}
                >
                  {t('settings.memory.v2.viewBotsAction', 'View bots')}
                </Button>
              )}
            </div>
          </div>

          {hasAdminSchema ? (
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-[13px] leading-5 font-medium text-foreground">
                  <KeyRound className="size-3.5 text-muted-foreground" />
                  {t('settings.memory.v2.adminCredentialsTitle', 'Admin credentials')}
                </p>
                <p className="mt-0.5 text-[12.5px] leading-5 text-muted-foreground">
                  {adminConfigured
                    ? t(
                        'settings.memory.v2.adminCredentialsConfigured',
                        'Stored in the host keychain; credentials are never displayed.'
                      )
                    : t(
                        'settings.memory.v2.adminCredentialsMissing',
                        'No admin credentials configured yet. They are kept in the host keychain.'
                      )}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid={`v2-plugin-credentials-${descriptor.id}`}
                aria-expanded={adminEditorId === descriptor.id}
                onClick={() =>
                  setAdminEditorId((current) => (current === descriptor.id ? null : descriptor.id))
                }
              >
                {adminEditorId === descriptor.id
                  ? t('settings.memory.v2.collapseAction', 'Collapse')
                  : t('settings.memory.v2.updateCredentialsAction', 'Update credentials')}
              </Button>
            </div>
          ) : null}

          {adminEditorId === descriptor.id && hasAdminSchema ? (
            <div className="px-5 py-4">
              <MemoryProviderSchemaForm
                schema={descriptor.adminConfigSchema}
                savedValues={provider.adminConfig}
                secretConfigured={provider.adminSecretConfigured}
                saveLabel={t('settings.memory.v2.saveCredentialsAction', 'Save credentials')}
                onSave={async ({ config, secrets }) => {
                  await updateMemoryProviderAdminConfig(data.target, {
                    providerId: descriptor.id,
                    adminConfig: config,
                    secrets
                  })
                  await data.refreshAll()
                  toast.success(
                    t(
                      'settings.memory.adminConfigSavedToast',
                      'Updated admin credentials for {{name}}',
                      { name: descriptor.name }
                    )
                  )
                  setAdminEditorId(null)
                }}
              />
            </div>
          ) : null}

          <div className="px-5 py-3.5">
            <V2Details
              summary={t('settings.memory.v2.viewCapabilitiesAction', 'View plugin capabilities')}
            >
              {capabilityItems.length === 0 ? (
                <p>
                  {t(
                    'settings.memory.v2.noCapabilitiesDeclared',
                    'This plugin declares no capabilities.'
                  )}
                </p>
              ) : (
                <div className="grid grid-cols-4 gap-x-4 gap-y-2.5 @max-[815px]:grid-cols-2">
                  {capabilityItems.map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center gap-1.5 text-[12.5px] text-foreground"
                    >
                      <CheckCircle2 className="size-3.5 shrink-0 text-status-success" />
                      <span className="truncate">{item.label}</span>
                    </div>
                  ))}
                </div>
              )}
            </V2Details>
          </div>
        </div>
      </section>
    </V2Panel>
  )
}
