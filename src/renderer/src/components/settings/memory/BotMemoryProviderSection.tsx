import { ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  MEMORY_AUTO_INJECT_MODES,
  type MemoryAutoInjectMode,
  type PublicMemoryProviderInfo
} from '../../../../../shared/memory-providers'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { autoInjectModeLabel } from './memory-provider-presentation'

type BotMemoryProviderSectionProps = {
  botId: string
  loading: boolean
  error: string | null
  disabled: boolean
  enabledProviders: readonly PublicMemoryProviderInfo[]
  selectedProviderId: string | null
  selectedProvider: PublicMemoryProviderInfo | null
  selectedProviderMissingOrDisabled: boolean
  autoInjectMode: MemoryAutoInjectMode
  onRefresh: () => void
  onOpenGlobalMemory?: () => void
  onSelectProvider: (providerId: string) => void
  onSelectAutoInjectMode: (mode: string) => void
}

export function BotMemoryProviderSection({
  botId,
  loading,
  error,
  disabled,
  enabledProviders,
  selectedProviderId,
  selectedProvider,
  selectedProviderMissingOrDisabled,
  autoInjectMode,
  onRefresh,
  onOpenGlobalMemory,
  onSelectProvider,
  onSelectAutoInjectMode
}: BotMemoryProviderSectionProps): React.JSX.Element {
  const t = useTranslate()

  return (
    <SettingsGroup
      title={t('settings.memory.providerAndModeTitle', 'External memory plugin & mode')}
    >
      <div className="space-y-4 py-3">
        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
            <Loader2 className="size-3.5 animate-spin" />
            <span>{t('settings.memory.loadingProviders', 'Loading memory plugins…')}</span>
          </div>
        ) : error ? (
          <div className="flex items-center justify-between gap-2">
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
            <Button variant="outline" size="xs" onClick={onRefresh}>
              <RefreshCw className="size-3" />
              {t('settings.memory.retry', 'Retry')}
            </Button>
          </div>
        ) : enabledProviders.length === 0 ? (
          <div
            data-testid="no-enabled-memory-providers"
            className="flex flex-col items-start gap-2.5 rounded-lg border border-dashed border-border bg-muted/20 p-3.5"
          >
            <p className="text-xs font-medium text-foreground">
              {t(
                'settings.memory.noEnabledPluginsTitle',
                'No enabled external memory plugins available'
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.memory.noEnabledPluginsDescription',
                'Install and enable a memory provider plugin in Memory Settings before binding a bot.'
              )}
            </p>
            {onOpenGlobalMemory ? (
              <Button variant="outline" size="xs" onClick={onOpenGlobalMemory}>
                <ExternalLink className="size-3" />
                {t('settings.memory.openGlobalMemory', 'Open Memory Settings')}
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`provider-select-${botId}`} variant="dialog-field">
                {t('settings.memory.providerLabel', 'Memory plugin')}
              </Label>
              <Select
                value={selectedProviderId ?? ''}
                disabled={disabled}
                onValueChange={onSelectProvider}
              >
                <SelectTrigger id={`provider-select-${botId}`} size="sm" className="w-full">
                  <SelectValue
                    placeholder={t('settings.memory.choosePlugin', 'Select a memory plugin…')}
                  />
                </SelectTrigger>
                <SelectContent>
                  {enabledProviders.map((item) => (
                    <SelectItem key={item.descriptor.id} value={item.descriptor.id}>
                      {item.descriptor.name}
                    </SelectItem>
                  ))}
                  {selectedProviderMissingOrDisabled && selectedProviderId ? (
                    <SelectItem value={selectedProviderId} disabled>
                      {selectedProvider
                        ? t('settings.memory.disabledPluginOption', '{{name}} (disabled)', {
                            name: selectedProvider.descriptor.name
                          })
                        : t('settings.memory.missingPluginOption', '{{id}} (unavailable)', {
                            id: selectedProviderId
                          })}
                    </SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`inject-mode-${botId}`} variant="dialog-field">
                {t('settings.memory.autoInjectModeLabel', 'Auto-inject mode')}
              </Label>
              <Select
                value={autoInjectMode}
                disabled={disabled}
                onValueChange={onSelectAutoInjectMode}
              >
                <SelectTrigger id={`inject-mode-${botId}`} size="sm" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MEMORY_AUTO_INJECT_MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {autoInjectModeLabel(mode, t)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        )}

        {selectedProviderMissingOrDisabled ? (
          <div className="flex items-center gap-2 text-xs text-status-warning-text">
            <Badge variant="warning">
              {t('settings.memory.providerInactiveBadge', 'Inactive')}
            </Badge>
            <span>
              {t(
                'settings.memory.providerInactiveNotice',
                'Selected plugin is currently disabled or uninstalled. Enable it or choose another plugin.'
              )}
            </span>
          </div>
        ) : null}
      </div>
    </SettingsGroup>
  )
}
