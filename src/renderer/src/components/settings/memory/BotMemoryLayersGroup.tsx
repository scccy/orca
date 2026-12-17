import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsGroup } from '../section-layout/SettingsGroup'

type BotMemoryLayersGroupProps = {
  botId: string
  nativeOn: boolean
  externalOn: boolean
  disabled?: boolean
  onToggleNative: (checked: boolean) => void
  onToggleExternal: (checked: boolean) => void
}

export function BotMemoryLayersGroup({
  botId,
  nativeOn,
  externalOn,
  disabled = false,
  onToggleNative,
  onToggleExternal
}: BotMemoryLayersGroupProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsGroup
      title={t('settings.memory.botSwitchesTitle', 'Memory layers')}
      description={t(
        'settings.memory.botSwitchesDescription',
        'Native local memory and external memory plugins operate independently and can be combined freely.'
      )}
    >
      <div data-settings-row="" className="flex items-center justify-between gap-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor={`native-memory-${botId}`} variant="dialog-field">
            {t('settings.memory.nativeMemoryLabel', 'Native memory (local MEMORY.md)')}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.memory.nativeMemoryDescription',
              'Reads and updates local MEMORY.md and memory/ topic files in the bot home.'
            )}
          </p>
        </div>
        <Switch
          id={`native-memory-${botId}`}
          aria-label={t('settings.memory.nativeMemoryLabel', 'Native memory (local MEMORY.md)')}
          checked={nativeOn}
          disabled={disabled}
          onCheckedChange={onToggleNative}
        />
      </div>

      <div data-settings-row="" className="flex items-center justify-between gap-4 py-3">
        <div className="min-w-0 space-y-0.5">
          <Label htmlFor={`external-memory-${botId}`} variant="dialog-field">
            {t('settings.memory.externalMemoryLabel', 'External memory')}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.memory.externalMemoryDescription',
              'Connects this bot to an installed external memory provider plugin.'
            )}
          </p>
        </div>
        <Switch
          id={`external-memory-${botId}`}
          aria-label={t('settings.memory.externalMemoryLabel', 'External memory')}
          checked={externalOn}
          disabled={disabled}
          onCheckedChange={onToggleExternal}
        />
      </div>
    </SettingsGroup>
  )
}
