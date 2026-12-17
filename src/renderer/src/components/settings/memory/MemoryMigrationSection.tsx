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
import type { PublicMemoryProviderInfo } from '../../../../../shared/memory-providers'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import {
  MigrationConfirmResults,
  MigrationPreviewResults,
  targetBankFor
} from './MemoryMigrationParts'
import { useMemoryMigration } from './memory-migration-state'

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
  const migration = useMemoryMigration(target, hostId, migrationProviders)
  const providerId = migration.providerId
  const selectedProvider = migrationProviders.find(
    (provider) => provider.descriptor.id === providerId
  )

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
            <Select value={providerId} onValueChange={migration.selectProvider}>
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
              disabled={migration.previewing || migration.selectedBotIds.length === 0}
              onClick={() => void migration.handlePreview()}
            >
              {migration.previewing ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <ArrowRightLeft className="size-3" />
              )}
              {t('settings.memory.migrationPreviewAction', 'Preview selected bots ({{count}})', {
                count: migration.selectedBotIds.length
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
                      checked={migration.selectedBotIds.includes(bot.id)}
                      onChange={() => migration.toggleBot(bot.id)}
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
          {migration.migrationError ? (
            <p role="alert" className="text-xs text-destructive">
              {migration.migrationError}
            </p>
          ) : null}
          {migration.previews || migration.confirmResults ? (
            <div>
              <Button type="button" variant="ghost" size="xs" onClick={migration.resetLocal}>
                {t('settings.memory.migrationReturnAction', 'Back')}
              </Button>
            </div>
          ) : null}
          {migration.previews ? (
            <MigrationPreviewResults
              previews={migration.previews}
              selectedProvider={selectedProvider}
              bots={bots}
              confirmChecked={migration.confirmChecked}
              confirming={migration.confirming}
              cancelling={migration.cancelling}
              readyCount={migration.readyCount}
              onConfirmCheckedChange={migration.setConfirmChecked}
              onConfirm={() => void migration.handleConfirm()}
              onCancel={() => void migration.handleCancel()}
            />
          ) : null}
          {migration.confirmResults ? (
            <MigrationConfirmResults confirmResults={migration.confirmResults} />
          ) : null}
        </div>
      )}
    </SettingsGroup>
  )
}
