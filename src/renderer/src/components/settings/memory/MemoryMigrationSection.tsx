import { useState } from 'react'
import { ArrowRightLeft, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import type {
  MemoryProviderMigrationConfirmResult,
  MemoryProviderMigrationPreviewResult,
  PublicMemoryProviderInfo
} from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  cancelMemoryMigration,
  confirmMemoryMigration,
  previewMemoryMigration
} from '@/runtime/memory-providers/memory-providers-client'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { runWithFinally } from './memory-provider-presentation'
import {
  MigrationConfirmResults,
  MigrationPreviewResults,
  targetBankFor
} from './MemoryMigrationParts'

type MemoryMigrationSectionProps = {
  target: RuntimeClientTarget
  providers: readonly PublicMemoryProviderInfo[]
}

export function MemoryMigrationSection({
  target,
  providers
}: MemoryMigrationSectionProps): React.JSX.Element {
  const t = useTranslate()
  const hostId = getRuntimeTargetHostId(target)
  const bots = useHostBots(hostId)
  const migrationProviders = providers.filter(
    (provider) => provider.descriptor.capabilities.nativeMemoryMigration === true
  )
  const [selectedProviderId, setSelectedProviderId] = useState('')
  const providerId = selectedProviderId || migrationProviders[0]?.descriptor.id || ''
  const selectedProvider = migrationProviders.find(
    (provider) => provider.descriptor.id === providerId
  )
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>([])
  const [previews, setPreviews] = useState<MemoryProviderMigrationPreviewResult | null>(null)
  const [confirmResults, setConfirmResults] = useState<MemoryProviderMigrationConfirmResult | null>(
    null
  )
  const [confirmChecked, setConfirmChecked] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [migrationError, setMigrationError] = useState<string | null>(null)

  const toggleBot = (botId: string): void => {
    setSelectedBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId]
    )
  }

  const resetLocal = (): void => {
    setPreviews(null)
    setConfirmResults(null)
    setConfirmChecked(false)
    setMigrationError(null)
  }

  const handlePreview = async (): Promise<void> => {
    if (!providerId || selectedBotIds.length === 0) {
      return
    }
    setPreviewing(true)
    setMigrationError(null)
    setConfirmResults(null)
    setConfirmChecked(false)
    await runWithFinally(
      async () => {
        try {
          setPreviews(await previewMemoryMigration(target, { providerId, botIds: selectedBotIds }))
        } catch (error) {
          setMigrationError(error instanceof Error ? error.message : String(error))
        }
      },
      () => setPreviewing(false)
    )
  }

  const readyPreviews =
    previews?.bots.filter((bot) => bot.status === 'ready' && bot.previewToken) ?? []

  const handleConfirm = async (): Promise<void> => {
    if (!providerId || readyPreviews.length === 0 || !confirmChecked) {
      return
    }
    setConfirming(true)
    setMigrationError(null)
    await runWithFinally(
      async () => {
        try {
          setConfirmResults(
            await confirmMemoryMigration(target, {
              providerId,
              bots: readyPreviews.map((bot) => ({
                botId: bot.botId,
                previewToken: bot.previewToken!
              }))
            })
          )
          setConfirmChecked(false)
        } catch (error) {
          setMigrationError(error instanceof Error ? error.message : String(error))
        }
      },
      () => setConfirming(false)
    )
  }

  const handleCancel = async (): Promise<void> => {
    if (!providerId) {
      return
    }
    setCancelling(true)
    await runWithFinally(
      async () => {
        try {
          await cancelMemoryMigration(target, {
            providerId,
            ...(readyPreviews.length > 0 ? { botIds: readyPreviews.map((bot) => bot.botId) } : {})
          })
          setPreviews(null)
          setConfirmChecked(false)
        } catch (error) {
          setMigrationError(error instanceof Error ? error.message : String(error))
        }
      },
      () => setCancelling(false)
    )
  }

  return (
    <SettingsGroup
      title={t('settings.memory.migrationTitle', 'Migrate native memory')}
      description={t(
        'settings.memory.migrationDescription',
        'Preview a keep-original copy of each selected bot’s native memory files into its external provider bank, then confirm the import. Native files are never deleted.'
      )}
    >
      {migrationProviders.length === 0 ? (
        <p className="py-3 text-xs text-muted-foreground">
          {t(
            'settings.memory.migrationUnsupportedHint',
            'No installed memory provider declares nativeMemoryMigration. Migration is unavailable until a compatible plugin is installed.'
          )}
        </p>
      ) : (
        <div className="space-y-3 py-2">
          <div className="flex flex-wrap items-center gap-3">
            <Select value={providerId} onValueChange={setSelectedProviderId}>
              <SelectTrigger
                size="sm"
                aria-label={t('settings.memory.migrationProviderLabel', 'Migration provider')}
                className="w-56"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {migrationProviders.map((provider) => (
                  <SelectItem key={provider.descriptor.id} value={provider.descriptor.id}>
                    {provider.descriptor.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={previewing || selectedBotIds.length === 0}
              onClick={() => void handlePreview()}
            >
              {previewing ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <ArrowRightLeft className="size-3" />
              )}
              {t('settings.memory.migrationPreviewAction', 'Preview selected bots ({{count}})', {
                count: selectedBotIds.length
              })}
            </Button>
          </div>
          <ul className="space-y-1.5">
            {bots.map((bot) => {
              const authorized =
                bot.externalMemory?.on === true && bot.externalMemory.providerId === providerId
              const bank = targetBankFor(bot, selectedProvider)
              return (
                <li key={bot.id}>
                  <label className="flex flex-wrap items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={selectedBotIds.includes(bot.id)}
                      onChange={() => toggleBot(bot.id)}
                    />
                    <span className="font-medium text-foreground">{bot.name}</span>
                    <span className="text-muted-foreground">
                      {authorized
                        ? t('settings.memory.migrationAuthorizedBadge', 'Authorized')
                        : t('settings.memory.migrationNotAuthorizedBadge', 'Not authorized')}
                    </span>
                    {bank ? (
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {t('settings.memory.migrationTargetBankLabel', 'Target bank')}: {bank}
                      </span>
                    ) : null}
                  </label>
                </li>
              )
            })}
          </ul>
          {migrationError ? (
            <p role="alert" className="text-xs text-destructive">
              {migrationError}
            </p>
          ) : null}
          {previews || confirmResults ? (
            <div>
              <Button type="button" variant="ghost" size="xs" onClick={resetLocal}>
                {t('settings.memory.migrationReturnAction', 'Back')}
              </Button>
            </div>
          ) : null}
          {previews ? (
            <MigrationPreviewResults
              previews={previews}
              selectedProvider={selectedProvider}
              bots={bots}
              confirmChecked={confirmChecked}
              confirming={confirming}
              cancelling={cancelling}
              readyCount={readyPreviews.length}
              onConfirmCheckedChange={setConfirmChecked}
              onConfirm={() => void handleConfirm()}
              onCancel={() => void handleCancel()}
            />
          ) : null}
          {confirmResults ? <MigrationConfirmResults confirmResults={confirmResults} /> : null}
        </div>
      )}
    </SettingsGroup>
  )
}
