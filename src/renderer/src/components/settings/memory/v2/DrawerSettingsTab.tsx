import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { MemoryPluginLogo } from './memory-v2-arts'
import { V2Info, V2Tag } from './memory-v2-ui'
import type { BotMemoryDrawerState } from './use-bot-memory-drawer'

export function DrawerSettingsTab({
  state,
  fieldIdPrefix,
  takeoverActive,
  onOpenPlugins
}: {
  state: BotMemoryDrawerState
  fieldIdPrefix: string
  takeoverActive: boolean
  onOpenPlugins: () => void
}): React.JSX.Element {
  const {
    t,
    statusHint,
    hasAllConfiguredSecret,
    externalOn,
    nativeOn,
    setNativeOn,
    setExternalOn,
    setRevokePending,
    busy,
    enabledProviders,
    providerId,
    handleProviderChange,
    providerName,
    provider,
    autoInjectMode,
    handleAutoInjectToggle
  } = state
  const effectiveNativeOn = takeoverActive ? false : nativeOn
  return (
    <div className="space-y-4">
      <V2Info tone={hasAllConfiguredSecret && externalOn ? 'tint' : 'default'}>{statusHint}</V2Info>

      <div className="rounded-[13px] border border-border bg-card">
        <div className="flex items-start justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <label htmlFor={`${fieldIdPrefix}-native`}>
              {t('settings.memory.v2.nativeMemoryLabel', 'Native memory')}
            </label>
            <p className="mt-1 text-[12.5px] leading-4.5 text-muted-foreground">
              {takeoverActive
                ? t(
                    'settings.memory.v2.nativeMemoryDescTakeover',
                    'Controlled by global takeover. Native memory is off and cannot be enabled until takeover ends.'
                  )
                : t(
                    'settings.memory.v2.nativeMemoryDesc',
                    'Reads and updates MEMORY.md and the memory/ directory.'
                  )}
            </p>
          </div>
          <Switch
            id={`${fieldIdPrefix}-native`}
            checked={effectiveNativeOn}
            disabled={busy || takeoverActive}
            onCheckedChange={setNativeOn}
          />
        </div>
        <div className="border-t border-border">
          <div className="flex items-start justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <label htmlFor={`${fieldIdPrefix}-external`}>
                {t('settings.memory.v2.externalMemoryLabel', 'External memory')}
              </label>
              <p className="mt-1 text-[12.5px] leading-4.5 text-muted-foreground">
                {t(
                  'settings.memory.v2.externalMemoryDesc',
                  "Store and recall this bot's memory through the plugin."
                )}
              </p>
            </div>
            <Switch
              id={`${fieldIdPrefix}-external`}
              checked={externalOn}
              disabled={busy || takeoverActive}
              onCheckedChange={(next) => {
                setExternalOn(next)
                if (!next) {
                  setRevokePending(false)
                }
              }}
            />
          </div>
        </div>
      </div>

      {externalOn ? (
        <div className="rounded-[13px] border border-border bg-card px-4 py-3.5">
          {enabledProviders.length > 1 ? (
            <div className="mb-3 space-y-1.5">
              <Label htmlFor={`${fieldIdPrefix}-provider`} variant="dialog-field">
                {t('settings.memory.v2.providerLabel', 'Memory plugin')}
              </Label>
              <Select value={providerId} disabled={busy} onValueChange={handleProviderChange}>
                <SelectTrigger id={`${fieldIdPrefix}-provider`} size="sm" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {enabledProviders.map((entry) => (
                    <SelectItem key={entry.descriptor.id} value={entry.descriptor.id}>
                      {entry.descriptor.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="flex items-center gap-2.5">
            <MemoryPluginLogo size={26} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-medium text-foreground">{providerName}</p>
              {provider?.descriptor.version ? (
                <p className="text-[11.5px] text-muted-foreground">
                  v{provider.descriptor.version}
                </p>
              ) : null}
            </div>
            <V2Tag tone={hasAllConfiguredSecret ? 'ok' : 'wait'}>
              {hasAllConfiguredSecret
                ? t('settings.memory.v2.authorizedTag', 'Authorized')
                : t('settings.memory.v2.authorizeOnSaveTag', 'Authorize on save')}
            </V2Tag>
            <Button type="button" variant="theme-accent-link" size="xs" onClick={onOpenPlugins}>
              {t('settings.memory.v2.manageCredentials', 'Manage credentials')}
            </Button>
          </div>
          {!provider ? (
            <p role="alert" className="mt-2 text-[12.5px] text-destructive">
              {t(
                'settings.memory.v2.providerMissing',
                'The selected memory plugin is unavailable or disabled. Enable it in Memory plugins first.'
              )}
            </p>
          ) : null}
          <div className="mt-3 border-t border-border">
            <div className="flex items-start justify-between gap-4 pt-3">
              <div className="min-w-0">
                <label htmlFor={`${fieldIdPrefix}-auto-inject`}>
                  {t('settings.memory.v2.autoInjectLabel', 'Auto-inject')}
                </label>
                <p className="mt-1 text-[12.5px] leading-4.5 text-muted-foreground">
                  {t(
                    'settings.memory.v2.autoInjectDesc',
                    'Load relevant memory when a new session starts.'
                  )}
                </p>
              </div>
              <Switch
                id={`${fieldIdPrefix}-auto-inject`}
                checked={autoInjectMode !== 'manual'}
                disabled={busy || !provider}
                onCheckedChange={handleAutoInjectToggle}
              />
            </div>
          </div>
        </div>
      ) : null}

      <details className="border-t border-border pt-4">
        <summary className="cursor-pointer list-none text-[13px] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          {t('settings.memory.v2.workerDetails', 'When do Workers use the new configuration?')}
        </summary>
        <p className="mt-2.5 text-[12.5px] leading-5 text-muted-foreground">
          {t(
            'settings.memory.legacyTerminalLimitation',
            'Worker memory tools are injected only when Orca launches a fresh worker terminal. When the same Bot takes over the same still-running Orca terminal and its pre-provisioned memory channel is still valid, the existing process can continue with the current dispatch permissions intersected with the original channel ceiling, while the old dispatch authorization and scratch context are released. Cross-Bot takeovers, terminals without a valid channel, and closed, revoked, expired or credential-changed terminals need a fresh worker terminal; revoked credentials are never re-authorized.'
          )}
        </p>
      </details>
    </div>
  )
}
