import { RefreshCw } from 'lucide-react'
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
import { useTranslate } from '@/i18n/use-translate'
import type {
  MemoryProviderConfigField,
  MemoryProviderConfigFieldOption
} from '../../../../../shared/memory-providers'

export const DEFAULT_DYNAMIC_OPTION_VALUE = '__orca_default__'

export async function fetchFieldOptionsSafely(
  loader: (fieldKey: string) => Promise<MemoryProviderConfigFieldOption[]>,
  fieldKey: string
): Promise<MemoryProviderConfigFieldOption[]> {
  try {
    return await loader(fieldKey)
  } catch {
    return []
  }
}

export async function loadAllDynamicFieldOptions(
  fieldKeys: readonly string[],
  loader: (fieldKey: string) => Promise<MemoryProviderConfigFieldOption[]>,
  isCancelled: () => boolean,
  onLoaded: (results: Record<string, MemoryProviderConfigFieldOption[]>) => void,
  onDone: () => void
): Promise<void> {
  try {
    const entries = await Promise.all(
      fieldKeys.map(
        async (fieldKey) => [fieldKey, await fetchFieldOptionsSafely(loader, fieldKey)] as const
      )
    )
    if (isCancelled()) {
      return
    }
    const next: Record<string, MemoryProviderConfigFieldOption[]> = {}
    for (const [key, options] of entries) {
      next[key] = options
    }
    onLoaded(next)
  } finally {
    if (!isCancelled()) {
      onDone()
    }
  }
}

type MemoryDynamicOptionsFieldProps = {
  field: MemoryProviderConfigField
  inputId: string
  value: string
  options: readonly MemoryProviderConfigFieldOption[]
  loading: boolean
  disabled: boolean
  canRefresh: boolean
  warning?: string
  error?: string
  onChange: (next: string) => void
  onRefresh: () => void
}

export function MemoryDynamicOptionsField({
  field,
  inputId,
  value,
  options,
  loading,
  disabled,
  canRefresh,
  warning,
  error,
  onChange,
  onRefresh
}: MemoryDynamicOptionsFieldProps): React.JSX.Element {
  const t = useTranslate()
  const hasMatchingOption = options.some((option) => option.value === value)
  const selectValue =
    value.length === 0 && !field.required
      ? DEFAULT_DYNAMIC_OPTION_VALUE
      : hasMatchingOption
        ? value
        : ''

  return (
    <div className="space-y-1.5">
      <Label htmlFor={inputId} variant="dialog-field">
        {field.label}
        {field.required ? <span className="ml-1 text-destructive">*</span> : null}
      </Label>
      <div className="flex items-center gap-1.5">
        <Select
          value={selectValue}
          disabled={disabled}
          onValueChange={(next) => {
            onChange(next === DEFAULT_DYNAMIC_OPTION_VALUE ? '' : next)
          }}
        >
          <SelectTrigger
            id={`${inputId}-select`}
            size="sm"
            className="flex-1"
            aria-label={t('settings.memory.dynamicOptionsSelectAria', '{{label}} options', {
              label: field.label
            })}
          >
            <SelectValue
              placeholder={
                loading
                  ? t('settings.memory.loadingOptions', 'Loading options…')
                  : value.length > 0 && !hasMatchingOption
                    ? value
                    : (field.placeholder ?? t('settings.memory.selectOption', 'Select an option'))
              }
            />
          </SelectTrigger>
          <SelectContent>
            {!field.required ? (
              <SelectItem value={DEFAULT_DYNAMIC_OPTION_VALUE}>
                {t('settings.memory.defaultAutoOption', 'Default (auto-create per bot)')}
              </SelectItem>
            ) : null}
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {canRefresh ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={disabled || loading}
            aria-label={t('settings.memory.refreshOptions', 'Refresh options')}
            onClick={onRefresh}
          >
            <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} />
          </Button>
        ) : null}
      </div>
      {field.allowCustomValue || field.type !== 'select' ? (
        <Input
          id={inputId}
          type={field.type === 'url' ? 'url' : 'text'}
          variant="code"
          density="compact"
          disabled={disabled}
          aria-invalid={Boolean(error)}
          value={value}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : null}
      {field.description ? (
        <p className="text-xs text-muted-foreground">{field.description}</p>
      ) : null}
      {warning ? (
        <p role="status" className="text-xs text-status-warning-text">
          {warning}
        </p>
      ) : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  )
}
