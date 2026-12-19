import { useMemo, useState } from 'react'
import { Loader2, ShieldCheck, Users } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import {
  setMemoryGlobalTakeover,
  setMemoryProviderDelegation
} from '@/runtime/memory-providers/memory-providers-client'
import type { Bot } from '../../../../../../shared/bot-types'
import { MemoryMigrationSection } from '../MemoryMigrationSection'
import type { MemoryV2Data } from './use-memory-v2-data'
import { botProviderId, botReadiness } from './memory-v2-helpers'
import { TakeoverDialog } from './TakeoverDialog'
import { V2Info, V2Modal, V2Panel, V2SectionHead, V2Tag } from './memory-v2-ui'

const NO_DELEGATE_VALUE = '__none__'

export function GlobalPage({
  data,
  onOpenPluginsPage
}: {
  data: MemoryV2Data
  onOpenPluginsPage: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const takeover = data.takeoverState.takeover
  const active = takeover?.active === true
  const [takeoverOpen, setTakeoverOpen] = useState(false)
  const [pendingDelegate, setPendingDelegate] = useState<{
    value: string
    label: string
  } | null>(null)
  const [delegationBusy, setDelegationBusy] = useState(false)
  const [delegationError, setDelegationError] = useState<string | null>(null)

  const serverReadyById = useMemo(() => {
    const map = new Map<string, boolean>()
    for (const entry of takeover?.bots ?? []) {
      map.set(entry.botId, entry.ready)
    }
    return map
  }, [takeover])

  const botsWithStatus = useMemo(() => {
    return data.bots.map((bot: Bot) => {
      const providerId = botProviderId(bot) ?? data.provider?.descriptor.id
      const provider =
        data.providers.find((entry) => entry.descriptor.id === providerId) ?? data.provider
      const local = botReadiness(bot, provider, data.botSecrets[bot.id])
      const ready =
        local.status === 'off' || local.status === 'pluginDisabled'
          ? false
          : (serverReadyById.get(bot.id) ?? local.ready)
      return { bot, ready }
    })
  }, [data.botSecrets, data.bots, data.provider, data.providers, serverReadyById])

  const botName = (botId: string): string =>
    data.bots.find((bot) => bot.id === botId)?.name ?? botId

  const readyCount = botsWithStatus.filter((entry) => entry.ready).length
  const currentDelegateId = data.delegation?.delegateBotId ?? null
  const delegateSelectValue = currentDelegateId ?? NO_DELEGATE_VALUE

  const handleTakeover = async (enabled: boolean): Promise<boolean> => {
    try {
      await setMemoryGlobalTakeover(data.target, { enabled })
      await data.refreshAll()
      toast.success(
        enabled
          ? t('settings.memory.v2.takeoverEnabledToast', 'Enabled global takeover')
          : t('settings.memory.v2.takeoverDisabledToast', 'Restored per-bot configuration')
      )
      return true
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
      await data.refreshAll()
      return false
    }
  }

  const requestDelegateChange = (nextValue: string): void => {
    if (nextValue === delegateSelectValue) {
      return
    }
    setDelegationError(null)
    const delegateBotId = nextValue === NO_DELEGATE_VALUE ? null : nextValue
    setPendingDelegate({
      value: nextValue,
      label: delegateBotId
        ? t('settings.memory.v2.delegateChangeTitle', 'Change main bot?')
        : t('settings.memory.v2.delegateClearTitle', 'Remove main-bot delegation?')
    })
  }

  const confirmDelegateChange = async (): Promise<void> => {
    if (!pendingDelegate || delegationBusy) {
      return
    }
    const delegateBotId = pendingDelegate.value === NO_DELEGATE_VALUE ? null : pendingDelegate.value
    setDelegationBusy(true)
    setDelegationError(null)
    try {
      await setMemoryProviderDelegation(data.target, { delegateBotId })
      await data.refreshAll()
      refreshBotHost(data.hostId)
      toast.success(t('settings.memory.v2.delegationSavedToast', 'Updated main-bot delegation'))
      setPendingDelegate(null)
    } catch (err) {
      setDelegationError(err instanceof Error ? err.message : String(err))
    } finally {
      setDelegationBusy(false)
    }
  }

  const pendingDelegateBody =
    pendingDelegate && pendingDelegate.value !== NO_DELEGATE_VALUE
      ? t(
          'settings.memory.v2.delegateChangeBody',
          '"{{name}}" will manage memory configuration, knowledge base creation, and diagnostics. Admin credentials stay on the host.',
          { name: botName(pendingDelegate.value) }
        )
      : t(
          'settings.memory.v2.delegateClearBody',
          'No bot will be delegated to manage the memory service.'
        )

  const migrationCapable = data.providers.some(
    (provider) => provider.descriptor.capabilities.nativeMemoryMigration === true
  )

  return (
    <div className="space-y-2">
      <V2SectionHead
        title={t('settings.memory.v2.globalTakeoverSectionTitle', 'Global takeover')}
        subtitle={t(
          'settings.memory.v2.globalTakeoverSectionSubtitle',
          'Decide whether new sessions use only external memory.'
        )}
      />
      <V2Panel className="mb-5">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[13.5px] leading-5 font-medium text-foreground">
              <ShieldCheck className="size-4 shrink-0 text-muted-foreground" />
              {active
                ? t(
                    'settings.memory.v2.globalTakeoverActive',
                    'External memory is in global takeover'
                  )
                : t('settings.memory.v2.globalTakeoverInactive', 'Per-bot configuration')}
            </p>
            <p className="mt-1 text-[12.5px] leading-5 text-muted-foreground">
              {active
                ? t(
                    'settings.memory.v2.globalTakeoverActiveSub',
                    "New sessions use only each bot's external memory. Native memory files stay local; SOUL and normal workflows are unchanged."
                  )
                : t(
                    'settings.memory.v2.globalTakeoverInactiveSub',
                    'Each bot can choose native memory, external memory, or both. {{ready}}/{{total}} bots ready.',
                    { ready: readyCount, total: data.bots.length }
                  )}
            </p>
            {data.takeoverState.error ? (
              <p role="alert" className="mt-1.5 text-[12.5px] break-all text-destructive">
                {data.takeoverState.error}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {active ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setTakeoverOpen(true)}
              >
                {t('settings.memory.v2.restoreIndependentAction', 'Restore per-bot config')}
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setTakeoverOpen(true)}
                >
                  {t(
                    'settings.memory.v2.viewTakeoverConditionsAction',
                    'View takeover requirements'
                  )}
                </Button>
                <Button
                  type="button"
                  variant="theme-accent"
                  size="sm"
                  onClick={() => setTakeoverOpen(true)}
                >
                  {t('settings.memory.v2.enableTakeoverAction', 'Enable global takeover')}
                </Button>
              </>
            )}
          </div>
        </div>
      </V2Panel>

      <V2SectionHead
        title={t('settings.memory.v2.globalDelegateSectionTitle', 'Management permissions')}
        subtitle={t(
          'settings.memory.v2.globalDelegateSectionSubtitle',
          'The main bot can configure memory, create knowledge bases, and run diagnostics.'
        )}
      />
      <V2Panel className="mb-5">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0 max-w-[440px]">
            <p className="flex items-center gap-2 text-[13.5px] leading-5 font-medium text-foreground">
              <Users className="size-4 shrink-0 text-muted-foreground" />
              {t('settings.memory.v2.delegateMainBotTitle', 'Delegate main bot')}
            </p>
            <p className="mt-1 text-[12.5px] leading-5 text-muted-foreground">
              {t(
                'settings.memory.v2.delegateMainBotSub',
                'Operates through controlled RPC; admin keys stay in the host keychain.'
              )}
            </p>
            {data.delegation === null && !delegationError ? (
              <p className="mt-1 flex items-center gap-1.5 text-[12px] text-muted-foreground">
                <Loader2 className="size-3 animate-spin" />
                {t('settings.memory.v2.delegationLoading', 'Loading delegation settings…')}
              </p>
            ) : null}
            {delegationError && !pendingDelegate ? (
              <p role="alert" className="mt-1.5 text-[12.5px] break-all text-destructive">
                {delegationError}
              </p>
            ) : null}
          </div>
          <Select value={delegateSelectValue} onValueChange={requestDelegateChange}>
            <SelectTrigger
              size="sm"
              className="w-52"
              aria-label={t(
                'settings.memory.delegateBotLabel',
                'Delegate memory operations to bot'
              )}
              disabled={data.delegation === null && !delegationError}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_DELEGATE_VALUE}>
                {t('settings.memory.delegateNone', 'No delegation')}
              </SelectItem>
              {data.bots.map((bot) => (
                <SelectItem key={bot.id} value={bot.id}>
                  {bot.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </V2Panel>

      {migrationCapable ? (
        <div className="mb-5 [&_[data-settings-group-heading]]:text-[17px]">
          <MemoryMigrationSection target={data.target} providers={data.providers} />
        </div>
      ) : (
        <>
          <V2SectionHead
            title={t('settings.memory.v2.globalMigrationSectionTitle', 'Native memory migration')}
            subtitle={t(
              'settings.memory.v2.globalMigrationSectionSubtitle',
              'Optional: keep native files and import a copy into external memory.'
            )}
          />
          <V2Panel className="mb-5">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="min-w-0">
                <p className="text-[13.5px] leading-5 font-medium text-foreground">
                  {data.providers.length > 0
                    ? data.providers.map((provider) => provider.descriptor.name).join('、')
                    : t('settings.memory.v2.noPluginName', 'No memory plugin installed')}
                </p>
                <p className="mt-1 text-[12.5px] leading-5 text-muted-foreground">
                  {t(
                    'settings.memory.v2.globalMigrationUnsupportedSub',
                    'The current plugin does not support migration; global takeover is unaffected.'
                  )}
                </p>
              </div>
              <V2Tag tone="neutral">
                {t('settings.memory.v2.migrationUnsupportedTag', 'Not supported')}
              </V2Tag>
            </div>
            <div className="border-t border-border px-5 py-4">
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between text-[13px] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                  <span>
                    {t('settings.memory.v2.migrationHowItWorks', 'How does migration work?')}
                  </span>
                  <span
                    aria-hidden="true"
                    className="text-[11px] transition-transform group-open:rotate-90"
                  >
                    ▸
                  </span>
                </summary>
                <p className="mt-2.5 text-[12.5px] leading-5 text-muted-foreground">
                  {t(
                    'settings.memory.v2.migrationHowItWorksBody',
                    "Migration first previews a copy of each bot's native memory files, then imports them into the external memory bank after confirmation. Native files stay local and are never deleted; global takeover is not enabled automatically."
                  )}
                </p>
              </details>
            </div>
          </V2Panel>
        </>
      )}

      {active && !data.provider?.enabled ? (
        <V2Info tone="warn" className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {t(
              'settings.memory.v2.takeoverPluginDisabledHint',
              'The memory plugin is disabled during global takeover. Check its status in Memory plugins, or restore per-bot configuration in Global settings first.'
            )}
          </span>
          <Button type="button" variant="theme-accent-link" size="sm" onClick={onOpenPluginsPage}>
            {t('settings.memory.v2.managePluginsAction', 'Manage plugins')}
          </Button>
        </V2Info>
      ) : null}

      <TakeoverDialog
        open={takeoverOpen}
        onOpenChange={setTakeoverOpen}
        data={data}
        botsWithStatus={botsWithStatus}
        onConfirm={handleTakeover}
        onOpenConnect={() => setTakeoverOpen(false)}
        onOpenPlugins={() => {
          setTakeoverOpen(false)
          onOpenPluginsPage()
        }}
      />

      {pendingDelegate ? (
        <V2Modal
          open
          onOpenChange={(open) => {
            if (!open && !delegationBusy) {
              setPendingDelegate(null)
              setDelegationError(null)
            }
          }}
          title={pendingDelegate.label}
          busy={delegationBusy}
          footer={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={delegationBusy}
                onClick={() => {
                  setPendingDelegate(null)
                  setDelegationError(null)
                }}
              >
                {t('settings.memory.cancelAction', 'Cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={delegationBusy}
                data-testid="v2-delegate-confirm"
                onClick={() => void confirmDelegateChange()}
              >
                {delegationBusy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {t('settings.memory.v2.confirmChangeAction', 'Confirm change')}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <p className="text-[13px] leading-5 text-muted-foreground">{pendingDelegateBody}</p>
            {delegationError ? (
              <V2Info tone="warn">
                <span role="alert" className="break-all">
                  {delegationError}
                </span>
              </V2Info>
            ) : null}
          </div>
        </V2Modal>
      ) : null}
    </div>
  )
}
