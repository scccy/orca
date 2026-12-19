import { useEffect, useMemo, useState } from 'react'
import { Loader2, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { updateBotReporting } from '@/components/bots/bot-update-reporting'
import { initializeAuthorizedMemoryBots } from '@/runtime/memory-providers/memory-providers-client'
import type { MemoryProviderInitializeBotResult } from '../../../../../../shared/memory-providers'
import type { MemoryV2Data } from './use-memory-v2-data'
import { botProviderId, externalMemoryOn, nativeMemoryOn } from './memory-v2-helpers'
import { connectCandidateBots } from './memory-v2-banks'
import { V2Info, V2Modal, V2Tag } from './memory-v2-ui'

export function BotConnectDialog({
  open,
  onOpenChange,
  initialBotIds,
  data,
  onChanged,
  onOpenBot
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialBotIds: string[]
  data: MemoryV2Data
  onChanged: () => Promise<void>
  onOpenBot: (botId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [providerId, setProviderId] = useState(
    data.provider?.descriptor.id ?? data.enabledProviders[0]?.descriptor.id ?? ''
  )
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set(initialBotIds))
  const [preserveNative, setPreserveNative] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<MemoryProviderInitializeBotResult[] | null>(null)

  const initialKey = initialBotIds.join(',')
  useEffect(() => {
    if (!open) {
      return
    }
    setProviderId(data.provider?.descriptor.id ?? data.enabledProviders[0]?.descriptor.id ?? '')
    setSelectedIds(new Set(initialBotIds))
    setPreserveNative(true)
    setError(null)
    setResults(null)
  }, [open, initialKey, initialBotIds, data.provider, data.enabledProviders])

  const provider = data.providers.find((entry) => entry.descriptor.id === providerId)
  const supportsProvisioning = Boolean(provider?.descriptor.capabilities.autoProvisionBotKey)

  const candidates = useMemo(
    () => connectCandidateBots(data.bots, provider, data.botSecrets, providerId),
    [data.botSecrets, data.bots, provider, providerId]
  )

  const selectedBots = data.bots.filter((bot) => selectedIds.has(bot.id))
  const namesText =
    selectedBots.length === 1
      ? `「${selectedBots[0].name || selectedBots[0].id}」`
      : t('settings.memory.v2.selectedBotsCount', '{{count}} selected bots', {
          count: selectedBots.length
        })

  const toggle = (botId: string, checked: boolean): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) {
        next.add(botId)
      } else {
        next.delete(botId)
      }
      return next
    })
  }

  const resultLabel = (status: MemoryProviderInitializeBotResult['status']): string =>
    status === 'provisioned'
      ? t('settings.memory.initStatus.provisioned', 'Initialized')
      : status === 'already_initialized'
        ? t('settings.memory.initStatus.alreadyInitialized', 'Already initialized')
        : t('settings.memory.initStatus.failed', 'Failed')

  const confirm = async (): Promise<void> => {
    if (!provider || selectedIds.size === 0) {
      return
    }
    setBusy(true)
    setError(null)
    setResults(null)
    try {
      const candidateIds = new Set(candidates.map((bot) => bot.id))
      const targetIds = [...selectedIds].filter((id) => candidateIds.has(id))
      if (targetIds.length === 0) {
        setError(t('settings.memory.v2.connectNoSelection', 'Select at least one bot to connect.'))
        return
      }
      const response = await initializeAuthorizedMemoryBots(data.target, {
        providerId: provider.descriptor.id,
        selectedBotIds: targetIds
      })
      if (!response.supported) {
        setError(
          t(
            'settings.memory.v2.connectUnsupported',
            "The current plugin does not declare auto-provisioning, so one-click connect is unavailable. Open the bot's settings and enter its dedicated key manually."
          )
        )
        return
      }
      const succeeded = response.results.filter(
        (entry) => entry.status === 'provisioned' || entry.status === 'already_initialized'
      )
      const nativeFailed: string[] = []
      await Promise.all(
        succeeded.map(async (entry) => {
          const bot = data.bots.find((candidate) => candidate.id === entry.botId)
          if (!bot) {
            return
          }
          if (nativeMemoryOn(bot) === preserveNative) {
            return
          }
          const saved = await updateBotReporting(
            { id: bot.id, hostId: bot.hostId },
            { nativeMemory: { on: preserveNative } }
          )
          if (!saved) {
            nativeFailed.push(entry.botId)
          }
        })
      )
      if (succeeded.length > 0) {
        await refreshBotHost(data.hostId)
      }
      await onChanged()
      setResults(response.results)
      const failedCount = response.summary.failed + nativeFailed.length
      if (failedCount === 0 && succeeded.length > 0) {
        toast.success(
          t('settings.memory.v2.connectedToast', 'Connected {{count}} bots', {
            count: succeeded.length
          })
        )
        onOpenChange(false)
        return
      }
      const message =
        succeeded.length > 0
          ? t(
              'settings.memory.v2.connectPartial',
              'Connected {{ok}} bots; {{failed}} did not finish. Failed configurations remain unchanged; check the reasons below and try again.',
              { ok: succeeded.length, failed: failedCount }
            )
          : t(
              'settings.memory.v2.connectFailed',
              'No bots were connected. Check the reasons below and try again.'
            )
      setError(message)
      toast.error(message)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  const canConfirm = Boolean(
    provider && provider.enabled && supportsProvisioning && selectedIds.size > 0 && !busy
  )

  return (
    <V2Modal
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) {
          return
        }
        onOpenChange(next)
      }}
      busy={busy}
      title={t('settings.memory.v2.connectTitle', 'Connect external memory')}
      description={t(
        'settings.memory.v2.connectDesc',
        'Connecting {{names}} automatically provisions a dedicated key and memory bank for each bot. Existing bindings are kept.',
        { names: namesText || t('settings.memory.v2.selectedBotsFallback', 'Selected bots') }
      )}
      footer={
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {t('settings.memory.cancelAction', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="theme-accent"
            size="sm"
            disabled={!canConfirm}
            onClick={() => void confirm()}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('settings.memory.v2.confirmConnectAction', 'Connect ({{count}})', {
              count: selectedIds.size
            })}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {data.enabledProviders.length > 1 ? (
          <div className="space-y-1.5">
            <label className="block text-[13px] font-medium text-foreground">
              {t('settings.memory.v2.providerLabel', 'Memory plugin')}
            </label>
            <Select value={providerId} disabled={busy} onValueChange={setProviderId}>
              <SelectTrigger size="sm" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {data.enabledProviders.map((entry) => (
                  <SelectItem key={entry.descriptor.id} value={entry.descriptor.id}>
                    {entry.descriptor.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        {!provider ? (
          <V2Info tone="warn">
            {t(
              'settings.memory.v2.connectNoProvider',
              'No memory plugin is installed. Install and enable a plugin that supports external memory in Memory plugins first.'
            )}
          </V2Info>
        ) : !provider.enabled ? (
          <V2Info tone="warn">
            {t(
              'settings.memory.v2.connectProviderDisabled',
              'The memory plugin is disabled. Enable it in Memory plugins before connecting.'
            )}
          </V2Info>
        ) : null}

        {provider && provider.enabled && !supportsProvisioning ? (
          <V2Info tone="warn">
            {t(
              'settings.memory.v2.connectUnsupported',
              "The current plugin does not declare auto-provisioning, so one-click connect is unavailable. Open the bot's settings and enter its dedicated key manually."
            )}
          </V2Info>
        ) : null}

        {candidates.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">
            {t('settings.memory.v2.connectNoCandidates', 'No bots need connecting.')}
          </p>
        ) : (
          <div className="overflow-hidden rounded-[10px] border border-border">
            {candidates.map((bot, index) => {
              const checked = selectedIds.has(bot.id)
              const bindable = !botProviderId(bot) || botProviderId(bot) === providerId
              return (
                <div
                  key={bot.id}
                  className={`flex items-center gap-2.5 px-3.5 py-2.5 ${
                    index > 0 ? 'border-t border-border ' : ''
                  }${checked ? 'bg-ai-action-accent/5' : ''}`}
                >
                  <Checkbox
                    id={`v2-connect-${bot.id}`}
                    checked={checked}
                    disabled={busy || !bindable}
                    onCheckedChange={(next) => toggle(bot.id, next === true)}
                  />
                  <label
                    htmlFor={`v2-connect-${bot.id}`}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5"
                  >
                    <BotAvatar bot={bot} className="size-[28px] shrink-0 rounded-[9px]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-foreground">
                        {bot.name || bot.id}
                      </span>
                    </span>
                    {!bindable ? (
                      <V2Tag tone="neutral">
                        {t('settings.memory.v2.boundElsewhere', 'Bound to another plugin')}
                      </V2Tag>
                    ) : (
                      <V2Tag tone="neutral">
                        {externalMemoryOn(bot)
                          ? t('settings.memory.v2.statusNeedsAuth', 'Needs authorization')
                          : t('settings.memory.v2.statusOff', 'Off')}
                      </V2Tag>
                    )}
                  </label>
                </div>
              )
            })}
          </div>
        )}

        <div className="flex items-start justify-between gap-4 rounded-[10px] border border-border bg-card px-3.5 py-3">
          <div className="min-w-0">
            <label
              htmlFor="v2-connect-preserve-native"
              className="text-[13px] font-medium text-foreground"
            >
              {t('settings.memory.v2.preserveNativeLabel', 'Preserve native memory')}
            </label>
            <p className="mt-1 text-[12px] leading-4 text-muted-foreground">
              {t(
                'settings.memory.v2.preserveNativeDesc',
                'Use both memories when on. When off, only external memory is used; local files are kept.'
              )}
            </p>
          </div>
          <Switch
            id="v2-connect-preserve-native"
            checked={preserveNative}
            disabled={busy}
            onCheckedChange={setPreserveNative}
          />
        </div>

        <V2Info className="flex items-start gap-2.5">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            {t(
              'settings.memory.v2.connectInfo',
              'Connecting only affects the selected bots; it does not enable global takeover or migrate native files.'
            )}
          </span>
        </V2Info>

        {error ? (
          <p role="alert" className="text-[12.5px] leading-4.5 text-destructive">
            {error}
          </p>
        ) : null}

        {results && results.length > 0 ? (
          <div className="overflow-hidden rounded-[10px] border border-border">
            {results.map((entry, index) => (
              <div
                key={entry.botId}
                className={`flex flex-wrap items-start justify-between gap-2 px-3.5 py-2.5 text-[12.5px] ${
                  index > 0 ? 'border-t border-border' : ''
                }`}
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">
                    {entry.botName || entry.botId}
                  </p>
                  {entry.message ? (
                    <p className="mt-0.5 break-words text-muted-foreground">{entry.message}</p>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <V2Tag
                    tone={
                      entry.status === 'failed'
                        ? 'danger'
                        : entry.status === 'provisioned'
                          ? 'ok'
                          : 'neutral'
                    }
                  >
                    {resultLabel(entry.status)}
                  </V2Tag>
                  {entry.status === 'failed' ? (
                    <Button
                      type="button"
                      variant="theme-accent-link"
                      size="xs"
                      onClick={() => {
                        onOpenChange(false)
                        onOpenBot(entry.botId)
                      }}
                    >
                      {t('settings.memory.v2.configureAction', 'Configure')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </V2Modal>
  )
}
