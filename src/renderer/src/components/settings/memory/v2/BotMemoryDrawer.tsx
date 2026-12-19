import { useId } from 'react'
import { Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { BotAvatar } from '@/components/bots/BotAvatar'
import type { MemoryProviderPrBotProject } from '../../../../../../shared/memory-providers'
import type {
  PublicMemoryProviderInfo,
  SharedKnowledgeProjectKbInfo
} from '../../../../../../shared/memory-providers'
import type { Bot } from '../../../../../../shared/bot-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { DrawerConfirmModals } from './DrawerConfirmModals'
import { DrawerCredentialsTab } from './DrawerCredentialsTab'
import { DrawerScopesTab } from './DrawerScopesTab'
import { DrawerSettingsTab } from './DrawerSettingsTab'
import type { DrawerTab } from './use-bot-memory-drawer'
import { useBotMemoryDrawer } from './use-bot-memory-drawer'

export function BotMemoryDrawer({
  open,
  target,
  bot,
  providers,
  enabledProviders,
  activeProvider,
  hostBots,
  prBots,
  projectKbs,
  botSecretConfigured,
  takeoverActive,
  onClose,
  onSaved,
  onOpenPlugins
}: {
  open: boolean
  target: RuntimeClientTarget
  bot: Bot
  providers: readonly PublicMemoryProviderInfo[]
  enabledProviders: readonly PublicMemoryProviderInfo[]
  activeProvider: PublicMemoryProviderInfo | undefined
  hostBots: readonly Bot[]
  prBots: readonly MemoryProviderPrBotProject[]
  projectKbs: readonly SharedKnowledgeProjectKbInfo[]
  botSecretConfigured: Readonly<Record<string, boolean>> | undefined
  takeoverActive: boolean
  onClose: () => void
  onSaved: () => Promise<void>
  onOpenPlugins: () => void
}): React.JSX.Element {
  const fieldIdPrefix = useId()
  const state = useBotMemoryDrawer({
    open,
    target,
    bot,
    providers,
    enabledProviders,
    activeProvider,
    hostBots,
    prBots,
    projectKbs,
    botSecretConfigured,
    takeoverActive,
    onClose,
    onSaved
  })
  const {
    t,
    tab,
    setTab,
    requestClose,
    busy,
    saveError,
    externalOn,
    hasAllConfiguredSecret,
    providerSupportsProvisioning,
    provider,
    handleSaveClick,
    handleAuthorizeAndSave
  } = state

  const tabButton = (value: DrawerTab, label: string): React.JSX.Element => (
    <button
      key={value}
      type="button"
      aria-pressed={tab === value}
      data-testid={`v2-drawer-tab-${value}`}
      onClick={() => setTab(value)}
      className={`h-[33px] flex-1 rounded-[7px] px-3 text-[13px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
        tab === value
          ? 'v2-accent-ink bg-card shadow-xs'
          : 'text-muted-foreground hover:text-foreground'
      }`}
    >
      {label}
    </button>
  )

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            requestClose()
          }
        }}
      >
        <SheetContent
          side="right"
          showCloseButton={false}
          className="flex w-full flex-col overflow-hidden sm:max-w-[480px]"
          onEscapeKeyDown={(event) => {
            event.preventDefault()
            if (!busy) {
              requestClose()
            }
          }}
        >
          <div className="v2-memory flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex items-center gap-3 px-6 pt-5 pb-1">
              <BotAvatar bot={bot} className="size-[40px] shrink-0 rounded-[13px]" />
              <div className="min-w-0 flex-1">
                <SheetTitle asChild>
                  <h2 className="truncate text-[18px] leading-6 font-semibold text-foreground">
                    {bot.name || bot.id}
                  </h2>
                </SheetTitle>
                <SheetDescription asChild>
                  <p className="truncate font-mono text-[11.5px] text-muted-foreground">{bot.id}</p>
                </SheetDescription>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                aria-label={t('common.close', 'Close')}
                onClick={requestClose}
              >
                <X className="size-4" />
              </Button>
            </div>

            <div className="mx-6 mt-4 flex gap-0.5 rounded-[9px] bg-muted/60 p-1" role="tablist">
              {tabButton('settings', t('settings.memory.v2.tabSettings', 'Memory settings'))}
              {tabButton(
                'credentials',
                t('settings.memory.v2.tabCredentials', 'Credentials & policy')
              )}
              {tabButton('scopes', t('settings.memory.v2.tabScopes', 'Access scopes'))}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 scrollbar-sleek">
              {tab === 'settings' ? (
                <DrawerSettingsTab
                  state={state}
                  fieldIdPrefix={fieldIdPrefix}
                  takeoverActive={takeoverActive}
                  onOpenPlugins={onOpenPlugins}
                />
              ) : null}
              {tab === 'credentials' ? (
                <DrawerCredentialsTab
                  state={state}
                  bot={bot}
                  target={target}
                  fieldIdPrefix={fieldIdPrefix}
                />
              ) : null}
              {tab === 'scopes' ? (
                <DrawerScopesTab state={state} bot={bot} target={target} />
              ) : null}
            </div>

            {saveError ? (
              <div
                role="alert"
                className="border-t border-border px-6 py-3 text-[12.5px] text-destructive"
              >
                {saveError}
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2 border-t border-border px-6 py-4">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={requestClose}
              >
                {t('settings.memory.cancelAction', 'Cancel')}
              </Button>
              {externalOn && !hasAllConfiguredSecret && providerSupportsProvisioning ? (
                <Button
                  type="button"
                  variant="theme-accent"
                  size="sm"
                  disabled={busy || !provider}
                  onClick={() => void handleAuthorizeAndSave()}
                >
                  {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                  {t('settings.memory.v2.authorizeAndSave', 'Authorize and save')}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="theme-accent"
                  size="sm"
                  disabled={busy || (!provider && externalOn)}
                  onClick={handleSaveClick}
                >
                  {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                  {t('settings.memory.v2.saveConfiguration', 'Save configuration')}
                </Button>
              )}
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <DrawerConfirmModals state={state} onClose={onClose} />
    </>
  )
}
