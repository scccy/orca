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
import { fetchProviderFieldOptions, resolveBotFieldWarning } from '../bot-memory-config-actions'
import { MemoryDynamicOptionsField, fetchFieldOptionsSafely } from '../MemoryDynamicOptionsField'
import type { MemoryProviderConfigField } from '../../../../../../shared/memory-providers'
import type { Bot } from '../../../../../../shared/bot-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BotMemoryDrawerState } from './use-bot-memory-drawer'

export function DrawerFieldControl({
  state,
  bot,
  target,
  field,
  fieldIdPrefix
}: {
  state: BotMemoryDrawerState
  bot: Bot
  target: RuntimeClientTarget
  field: MemoryProviderConfigField
  fieldIdPrefix: string
}): React.JSX.Element {
  const {
    t,
    hostBots,
    config,
    setConfig,
    provider,
    busy,
    schema,
    dynamicOptions,
    setDynamicOptions,
    loadingOptions
  } = state
  const inputId = `${fieldIdPrefix}-${field.key}`
  const value = config[field.key]
  const stringValue = typeof value === 'string' ? value : ''
  const warning =
    provider && field.uniquePerBot
      ? resolveBotFieldWarning({
          schema,
          hostBots,
          currentBotId: bot.id,
          providerId: provider.descriptor.id,
          fieldKey: field.key,
          value,
          t
        })
      : undefined

  if (field.type === 'boolean') {
    return (
      <div className="flex items-start justify-between gap-4 rounded-[10px] border border-border bg-card px-4 py-3">
        <div className="min-w-0">
          <Label htmlFor={inputId} variant="dialog-field">
            {field.label}
          </Label>
          {field.description ? (
            <p className="mt-1 text-[12.5px] leading-4.5 text-muted-foreground">
              {field.description}
            </p>
          ) : null}
        </div>
        <Switch
          id={inputId}
          checked={value === true}
          disabled={busy}
          onCheckedChange={(next) => setConfig((prev) => ({ ...prev, [field.key]: next }))}
        />
      </div>
    )
  }

  if (field.dynamicOptions) {
    return (
      <div className="space-y-1.5">
        <MemoryDynamicOptionsField
          field={field}
          inputId={inputId}
          value={stringValue}
          options={dynamicOptions[field.key] ?? field.options ?? []}
          loading={loadingOptions}
          disabled={busy}
          canRefresh={Boolean(provider)}
          warning={warning}
          onChange={(next) => setConfig((prev) => ({ ...prev, [field.key]: next }))}
          onRefresh={() => {
            if (!provider) {
              return
            }
            void (async () => {
              const options = await fetchFieldOptionsSafely(
                (fieldKey) =>
                  fetchProviderFieldOptions(target, provider.descriptor.id, fieldKey, bot.id),
                field.key
              )
              setDynamicOptions((prev) => ({ ...prev, [field.key]: options }))
            })()
          }}
        />
      </div>
    )
  }

  if (field.type === 'select') {
    return (
      <div className="space-y-1.5">
        <Label htmlFor={inputId} variant="dialog-field">
          {field.label}
        </Label>
        <Select
          value={stringValue}
          disabled={busy}
          onValueChange={(next) => setConfig((prev) => ({ ...prev, [field.key]: next }))}
        >
          <SelectTrigger id={inputId} size="sm" className="w-full">
            <SelectValue placeholder={field.placeholder} />
          </SelectTrigger>
          <SelectContent>
            {(field.options ?? []).map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {field.description ? (
          <p className="text-[12px] leading-4 text-muted-foreground">{field.description}</p>
        ) : null}
        {warning ? (
          <p role="status" className="text-[12px] leading-4 text-status-warning-text">
            {warning}
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor={inputId} variant="dialog-field">
        {field.label}
      </Label>
      <Input
        id={inputId}
        type={field.type === 'url' ? 'url' : 'text'}
        variant={field.type === 'url' ? 'code' : 'default'}
        density="compact"
        disabled={busy}
        value={stringValue}
        placeholder={field.placeholder}
        onChange={(event) => setConfig((prev) => ({ ...prev, [field.key]: event.target.value }))}
      />
      {field.description ? (
        <p className="text-[12px] leading-4 text-muted-foreground">{field.description}</p>
      ) : null}
      {warning ? (
        <p role="status" className="text-[12px] leading-4 text-status-warning-text">
          {warning}
        </p>
      ) : null}
    </div>
  )
}
