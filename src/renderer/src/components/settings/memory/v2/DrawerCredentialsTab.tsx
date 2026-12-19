import { Eye, EyeOff, KeyRound, ShieldCheck, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { MEMORY_AUTO_INJECT_MODES } from '../../../../../../shared/memory-providers'
import type { Bot } from '../../../../../../shared/bot-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { DrawerFieldControl } from './DrawerFieldControl'
import { V2Info, V2Tag } from './memory-v2-ui'
import type { BotMemoryDrawerState } from './use-bot-memory-drawer'

export function DrawerCredentialsTab({
  state,
  bot,
  target,
  fieldIdPrefix
}: {
  state: BotMemoryDrawerState
  bot: Bot
  target: RuntimeClientTarget
  fieldIdPrefix: string
}): React.JSX.Element {
  const {
    t,
    uniqueFields,
    bankWarning,
    autoInjectMode,
    setAutoInjectMode,
    setLastNonManualMode,
    externalOn,
    busy,
    provider,
    otherFields,
    hasAnyConfiguredSecret,
    hasAllConfiguredSecret,
    revokePending,
    secretFields,
    providerSupportsProvisioning,
    setRotateConfirmOpen,
    setRevokeConfirmOpen,
    configuredSecrets,
    secretDrafts,
    setSecretDrafts,
    clearedSecrets,
    setClearedSecrets,
    revealedSecrets,
    setRevealedSecrets
  } = state
  return (
    <div className="space-y-5" data-testid="v2-drawer-credentials">
      <div className="space-y-4">
        {uniqueFields.length > 0 ? (
          <div className="space-y-3">
            <h3 className="text-[13.5px] font-semibold text-foreground">
              {t('settings.memory.v2.targetBankTitle', 'Target memory bank')}
            </h3>
            {uniqueFields.map((field) => (
              <DrawerFieldControl
                key={field.key}
                state={state}
                bot={bot}
                target={target}
                field={field}
                fieldIdPrefix={fieldIdPrefix}
              />
            ))}
            {bankWarning ? (
              <p role="status" className="text-[12px] leading-4 text-status-warning-text">
                {bankWarning}
              </p>
            ) : (
              <p className="text-[12px] leading-4 text-muted-foreground">
                {t(
                  'settings.memory.v2.targetBankHint',
                  'Leave empty and the plugin creates a dedicated memory bank for each bot.'
                )}
              </p>
            )}
          </div>
        ) : (
          <V2Info>
            {t(
              'settings.memory.v2.noBankFieldHint',
              'This plugin has no separate bot memory-bank ID field; it is managed by the plugin.'
            )}
          </V2Info>
        )}

        <div className="space-y-1.5">
          <Label htmlFor={`${fieldIdPrefix}-mode`} variant="dialog-field">
            {t('settings.memory.v2.autoInjectStrategy', 'Auto-inject strategy')}
          </Label>
          <Select
            value={autoInjectMode}
            disabled={busy || !externalOn || !provider}
            onValueChange={(next) => {
              setAutoInjectMode(next)
              if (next !== 'manual') {
                setLastNonManualMode(next)
              }
            }}
          >
            <SelectTrigger id={`${fieldIdPrefix}-mode`} size="sm" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MEMORY_AUTO_INJECT_MODES.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {t(`settings.memory.autoInject.${mode}`, mode)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-[12px] leading-4 text-muted-foreground">
            {t(
              'settings.memory.v2.autoInjectStrategyHint',
              'Uses an injection mode the selected plugin actually supports: auto, manual, or deep.'
            )}
          </p>
        </div>

        {otherFields.length > 0 ? (
          <div className="space-y-3">
            <h3 className="text-[13.5px] font-semibold text-foreground">
              {t('settings.memory.v2.pluginConfigTitle', 'Plugin configuration')}
            </h3>
            {otherFields.map((field) => (
              <DrawerFieldControl
                key={field.key}
                state={state}
                bot={bot}
                target={target}
                field={field}
                fieldIdPrefix={fieldIdPrefix}
              />
            ))}
          </div>
        ) : null}
      </div>

      <div className="rounded-[13px] border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="size-4 text-muted-foreground" />
            <h3 className="text-[13.5px] font-semibold text-foreground">
              {t('settings.memory.v2.botKeyTitle', 'Bot-specific key')}
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            <V2Tag tone="neutral">
              {hasAnyConfiguredSecret
                ? t('settings.memory.v2.keyConfigured', 'Configured')
                : t('settings.memory.v2.keyNotConfigured', 'Not configured')}
            </V2Tag>
            <V2Tag tone={hasAllConfiguredSecret ? 'ok' : 'wait'}>
              {hasAllConfiguredSecret
                ? t('settings.memory.v2.authorizedTag', 'Authorized')
                : t('settings.memory.v2.notAuthorizedTag', 'Unauthorized')}
            </V2Tag>
          </div>
        </div>

        {revokePending ? (
          <V2Info tone="warn" className="mt-3">
            {t(
              'settings.memory.v2.revokePendingHint',
              "After saving, the bot's dedicated key is removed and external memory is turned off. Existing data is kept."
            )}
          </V2Info>
        ) : null}

        <div className="mt-3 space-y-3">
          {secretFields.map((field) => {
            const inputId = `${fieldIdPrefix}-secret-${field.key}`
            const configured = Boolean(configuredSecrets[field.key])
            const draft = secretDrafts[field.key] ?? ''
            const revealed = Boolean(revealedSecrets[field.key])
            return (
              <div key={field.key} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={inputId} variant="dialog-field">
                    {field.label}
                  </Label>
                  <span className="inline-flex items-center gap-1 text-[11.5px] text-muted-foreground">
                    <ShieldCheck className="size-3" />
                    {t('settings.memory.keychainManaged', 'Keychain')}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Input
                    id={inputId}
                    type={revealed ? 'text' : 'password'}
                    variant="code"
                    density="compact"
                    autoComplete="off"
                    disabled={busy || revokePending}
                    value={draft}
                    placeholder={
                      configured
                        ? t(
                            'settings.memory.secretStoredPlaceholder',
                            'Stored in Keychain — enter a new value to replace'
                          )
                        : (field.placeholder ??
                          t('settings.memory.secretEmptyPlaceholder', 'Enter secret value'))
                    }
                    onChange={(event) => {
                      const next = event.target.value
                      setSecretDrafts((prev) => ({ ...prev, [field.key]: next }))
                      if (next.length > 0 && clearedSecrets[field.key]) {
                        setClearedSecrets((prev) => ({ ...prev, [field.key]: false }))
                      }
                    }}
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={busy || draft.length === 0}
                    aria-label={
                      revealed
                        ? t('settings.memory.hideSecret', 'Hide input')
                        : t('settings.memory.showSecret', 'Show input')
                    }
                    onClick={() =>
                      setRevealedSecrets((prev) => ({
                        ...prev,
                        [field.key]: !prev[field.key]
                      }))
                    }
                  >
                    {revealed ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                  </Button>
                  {configured ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy || revokePending}
                      aria-label={t('settings.memory.clearSecret', 'Clear stored secret')}
                      onClick={() => {
                        setSecretDrafts((prev) => ({ ...prev, [field.key]: '' }))
                        setClearedSecrets((prev) => ({ ...prev, [field.key]: true }))
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>

        {secretFields.length > 0 ? (
          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            {providerSupportsProvisioning ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || revokePending || !provider}
                onClick={() => setRotateConfirmOpen(true)}
              >
                {hasAnyConfiguredSecret
                  ? t('settings.memory.v2.rotateKey', 'Rotate key')
                  : t('settings.memory.v2.authorizeAndGenerate', 'Authorize and generate key')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost-destructive"
              size="sm"
              disabled={busy || revokePending || (!hasAnyConfiguredSecret && !externalOn)}
              onClick={() => setRevokeConfirmOpen(true)}
            >
              {t('settings.memory.v2.revokeAuthorization', 'Revoke authorization')}
            </Button>
          </div>
        ) : null}

        <p className="mt-3 text-[12px] leading-4.5 text-muted-foreground">
          {t(
            'settings.memory.v2.keychainNote',
            'Keys are managed by the host keychain and are never displayed or logged.'
          )}
          {providerSupportsProvisioning
            ? ` ${t('settings.memory.v2.autoProvisionHint', 'The system provisions the key automatically after saving.')}`
            : ''}
        </p>
      </div>
    </div>
  )
}
