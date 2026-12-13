import { useEffect, useId, useState } from 'react'
import { Eye, EyeOff, KeyRound, Loader2, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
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
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type {
  MemoryProviderConfigField,
  MemoryProviderConfigFieldOption,
  MemoryProviderConfigValue
} from '../../../../../shared/memory-providers'
import {
  fetchFieldOptionsSafely,
  loadAllDynamicFieldOptions,
  MemoryDynamicOptionsField
} from './MemoryDynamicOptionsField'
import {
  buildSchemaSavePayload,
  initialSchemaValues,
  runWithFinally,
  validateSchemaFields
} from './memory-provider-presentation'

type MemoryProviderSchemaFormProps = {
  schema: readonly MemoryProviderConfigField[]
  savedValues?: Readonly<Record<string, MemoryProviderConfigValue>>
  secretConfigured?: Readonly<Record<string, boolean>>
  disabled?: boolean
  saveLabel?: string
  emptyLabel?: string
  extraActions?: React.ReactNode
  loadFieldOptions?: (fieldKey: string) => Promise<MemoryProviderConfigFieldOption[]>
  getFieldWarning?: (fieldKey: string, value: MemoryProviderConfigValue) => string | undefined
  onSave: (payload: {
    config: Record<string, MemoryProviderConfigValue>
    secrets: Record<string, string | null>
  }) => Promise<void>
}

export function MemoryProviderSchemaForm({
  schema,
  savedValues,
  secretConfigured,
  disabled = false,
  saveLabel,
  emptyLabel,
  extraActions,
  loadFieldOptions,
  getFieldWarning,
  onSave
}: MemoryProviderSchemaFormProps): React.JSX.Element {
  const t = useTranslate()
  const formId = useId()
  const [values, setValues] = useState<Record<string, MemoryProviderConfigValue>>(() =>
    initialSchemaValues(schema, savedValues)
  )
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({})
  const [clearedSecrets, setClearedSecrets] = useState<Record<string, boolean>>({})
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({})
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [dynamicOptionsByKey, setDynamicOptionsByKey] = useState<
    Record<string, MemoryProviderConfigFieldOption[]>
  >({})
  const [loadingDynamicOptions, setLoadingDynamicOptions] = useState(false)

  useEffect(() => {
    const dynamicFieldKeys = schema
      .filter((field) => field.dynamicOptions === true)
      .map((field) => field.key)
    if (!loadFieldOptions || dynamicFieldKeys.length === 0) {
      return
    }
    let cancelled = false
    setLoadingDynamicOptions(true)
    void loadAllDynamicFieldOptions(
      dynamicFieldKeys,
      loadFieldOptions,
      () => cancelled,
      (loaded) => setDynamicOptionsByKey(loaded),
      () => setLoadingDynamicOptions(false)
    )
    return () => {
      cancelled = true
    }
  }, [schema, loadFieldOptions])

  const handleRefreshFieldOptions = async (fieldKey: string): Promise<void> => {
    if (!loadFieldOptions) {
      return
    }
    setLoadingDynamicOptions(true)
    await runWithFinally(
      async () => {
        const options = await fetchFieldOptionsSafely(loadFieldOptions, fieldKey)
        setDynamicOptionsByKey((prev) => ({ ...prev, [fieldKey]: options }))
      },
      () => setLoadingDynamicOptions(false)
    )
  }

  if (schema.length === 0) {
    return (
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">
          {emptyLabel ??
            t('settings.memory.noSchemaFields', 'This plugin requires no configuration fields.')}
        </p>
        {extraActions ? (
          <div className="flex flex-wrap items-center gap-2">{extraActions}</div>
        ) : null}
      </div>
    )
  }

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const validationErrors = validateSchemaFields(
      schema,
      values,
      secretConfigured,
      secretDrafts,
      clearedSecrets,
      t
    )
    if (Object.keys(validationErrors).length > 0) {
      setFieldErrors(validationErrors)
      return
    }
    setFieldErrors({})
    setSubmitError(null)
    setSaving(true)
    await runWithFinally(
      async () => {
        try {
          const payload = buildSchemaSavePayload(
            schema,
            values,
            secretDrafts,
            clearedSecrets,
            savedValues
          )
          await onSave(payload)
          setSecretDrafts({})
          setClearedSecrets({})
          setRevealedSecrets({})
        } catch (err) {
          setSubmitError(err instanceof Error ? err.message : String(err))
        }
      },
      () => setSaving(false)
    )
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
      <div className="space-y-3">
        {schema.map((field) => {
          const inputId = `${formId}-${field.key}`
          const error = fieldErrors[field.key]
          if (field.type === 'boolean') {
            const checked = Boolean(values[field.key])
            return (
              <div key={field.key} className="flex items-center justify-between gap-4 py-1">
                <Label htmlFor={inputId} variant="dialog-field">
                  {field.label}
                  {field.required ? <span className="ml-1 text-destructive">*</span> : null}
                </Label>
                <Switch
                  id={inputId}
                  checked={checked}
                  disabled={disabled || saving}
                  onCheckedChange={(next) => setValues((prev) => ({ ...prev, [field.key]: next }))}
                />
              </div>
            )
          }

          if (field.secret) {
            const isConfigured =
              Boolean(secretConfigured?.[field.key]) && !clearedSecrets[field.key]
            const draft = secretDrafts[field.key] ?? ''
            const revealed = Boolean(revealedSecrets[field.key])
            return (
              <div key={field.key} className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor={inputId} variant="dialog-field">
                    {field.label}
                    {field.required ? <span className="ml-1 text-destructive">*</span> : null}
                  </Label>
                  <div className="flex items-center gap-1.5">
                    <Badge variant="compactOutline">
                      <KeyRound className="size-3" />
                      {t('settings.memory.keychainManaged', 'Keychain')}
                    </Badge>
                    <Badge variant={isConfigured ? 'success' : 'compactMuted'}>
                      {isConfigured
                        ? t('settings.memory.secretConfigured', 'Configured')
                        : clearedSecrets[field.key]
                          ? t('settings.memory.secretPendingClear', 'Will clear on save')
                          : t('settings.memory.secretNotSet', 'Not set')}
                    </Badge>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <Input
                    id={inputId}
                    type={revealed ? 'text' : 'password'}
                    variant="code"
                    density="compact"
                    autoComplete="off"
                    disabled={disabled || saving}
                    aria-invalid={Boolean(error)}
                    value={draft}
                    placeholder={
                      isConfigured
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
                    disabled={disabled || saving || draft.length === 0}
                    aria-label={
                      revealed
                        ? t('settings.memory.hideSecret', 'Hide input')
                        : t('settings.memory.showSecret', 'Show input')
                    }
                    onClick={() =>
                      setRevealedSecrets((prev) => ({ ...prev, [field.key]: !prev[field.key] }))
                    }
                  >
                    {revealed ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                  </Button>
                  {isConfigured ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={disabled || saving}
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
                {error ? <p className="text-xs text-destructive">{error}</p> : null}
              </div>
            )
          }

          if (field.dynamicOptions) {
            const dynamicOptions = dynamicOptionsByKey[field.key] ?? field.options ?? []
            const stringValue =
              typeof values[field.key] === 'string' ? String(values[field.key]) : ''
            return (
              <MemoryDynamicOptionsField
                key={field.key}
                field={field}
                inputId={inputId}
                value={stringValue}
                options={dynamicOptions}
                loading={loadingDynamicOptions}
                disabled={disabled || saving}
                canRefresh={Boolean(loadFieldOptions)}
                warning={getFieldWarning?.(field.key, values[field.key] ?? '')}
                error={error}
                onChange={(next) => setValues((prev) => ({ ...prev, [field.key]: next }))}
                onRefresh={() => void handleRefreshFieldOptions(field.key)}
              />
            )
          }

          if (field.type === 'select') {
            const options = field.options ?? []
            const currentValue =
              typeof values[field.key] === 'string' ? String(values[field.key]) : ''
            const warning = getFieldWarning?.(field.key, values[field.key] ?? '')
            return (
              <div key={field.key} className="space-y-1.5">
                <Label htmlFor={inputId} variant="dialog-field">
                  {field.label}
                  {field.required ? <span className="ml-1 text-destructive">*</span> : null}
                </Label>
                <Select
                  value={currentValue}
                  disabled={disabled || saving}
                  onValueChange={(next) => setValues((prev) => ({ ...prev, [field.key]: next }))}
                >
                  <SelectTrigger id={inputId} size="sm" className="w-full">
                    <SelectValue
                      placeholder={
                        field.placeholder ?? t('settings.memory.selectOption', 'Select an option')
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {options.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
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

          const stringValue = typeof values[field.key] === 'string' ? String(values[field.key]) : ''
          const warning = getFieldWarning?.(field.key, values[field.key] ?? '')
          return (
            <div key={field.key} className="space-y-1.5">
              <Label htmlFor={inputId} variant="dialog-field">
                {field.label}
                {field.required ? <span className="ml-1 text-destructive">*</span> : null}
              </Label>
              <Input
                id={inputId}
                type={field.type === 'url' ? 'url' : 'text'}
                variant={field.type === 'url' ? 'code' : 'default'}
                density="compact"
                disabled={disabled || saving}
                aria-invalid={Boolean(error)}
                value={stringValue}
                placeholder={field.placeholder}
                onChange={(event) => {
                  const next = event.target.value
                  setValues((prev) => ({ ...prev, [field.key]: next }))
                }}
              />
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
        })}
      </div>

      {submitError ? (
        <p role="alert" className="text-xs text-destructive">
          {submitError}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={disabled || saving}>
          {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {saveLabel ?? t('settings.memory.saveConfiguration', 'Save configuration')}
        </Button>
        {extraActions}
      </div>
    </form>
  )
}
