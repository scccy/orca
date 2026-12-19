import { ShieldCheck } from 'lucide-react'
import { BotMemoryScopeGrid } from '../BotMemoryScopeGrid'
import type { Bot } from '../../../../../../shared/bot-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { V2Info, V2Tag } from './memory-v2-ui'
import type { BotMemoryDrawerState } from './use-bot-memory-drawer'

export function DrawerScopesTab({
  state,
  bot,
  target
}: {
  state: BotMemoryDrawerState
  bot: Bot
  target: RuntimeClientTarget
}): React.JSX.Element {
  const {
    t,
    providerName,
    provider,
    providerId,
    externalOn,
    currentBankId,
    linkedProjects,
    linkedProjectKeys,
    managedProject,
    managedProjectName,
    botUsageMode,
    botProviderId
  } = state
  return (
    <div className="space-y-4" data-testid="v2-drawer-scopes">
      <p className="text-[13px] leading-5 text-muted-foreground">
        {t(
          'settings.memory.v2.scopesDesc',
          'Only {{name}} permissions are shown here. Project management authorization is set separately in Project knowledge.',
          { name: providerName }
        )}
      </p>

      <div className="overflow-hidden rounded-[13px] border border-border bg-card">
        <div className="border-b border-border px-4 py-3.5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[13.5px] font-medium text-foreground">
              {t('settings.memory.v2.layerPrivate', 'L1+L2 Private & project memory')}
            </h3>
            <V2Tag tone={externalOn ? 'ok' : 'neutral'}>
              {externalOn
                ? t('settings.memory.v2.tagReadWrite', 'Read/write')
                : t('settings.memory.v2.tagNotEnabled', 'Disabled')}
            </V2Tag>
          </div>
          <p className="mt-1 text-[12.5px] leading-4.5 text-muted-foreground">
            {t(
              'settings.memory.v2.layerPrivateDesc',
              'Private and project memory are distinguished by tags within the same memory bank.'
            )}
          </p>
          <code className="mt-2 block truncate rounded-md bg-muted/60 px-2 py-1 font-mono text-[12px] text-muted-foreground">
            {currentBankId}
          </code>
        </div>
        <div className="border-b border-border px-4 py-3.5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[13.5px] font-medium text-foreground">
              {t('settings.memory.v2.layerShared', 'L3 Shared project knowledge base')}
            </h3>
            <V2Tag tone={linkedProjects.length > 0 ? 'ok' : 'neutral'}>
              {linkedProjects.length > 0
                ? t('settings.memory.v2.tagReadOnly', 'Read-only')
                : externalOn
                  ? t('settings.memory.v2.tagNotLinked', 'Not linked')
                  : t('settings.memory.v2.tagNotEnabled', 'Disabled')}
            </V2Tag>
          </div>
          {linkedProjects.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {linkedProjects.map((kb) => (
                <code
                  key={kb.projectKey}
                  className="rounded-md bg-muted/60 px-2 py-1 font-mono text-[12px] text-foreground"
                >
                  {kb.name} · {kb.projectKey}
                </code>
              ))}
            </div>
          ) : (
            <p className="mt-1 text-[12.5px] leading-4.5 text-muted-foreground">
              {t(
                'settings.memory.v2.layerSharedEmpty',
                'No linked projects yet. You can set them in Project knowledge.'
              )}
            </p>
          )}
        </div>
        <div className="px-4 py-3.5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[13.5px] font-medium text-foreground">
              {t('settings.memory.v2.layerScratch', 'L4 Local scratch')}
            </h3>
            <V2Tag tone="neutral">
              {externalOn
                ? t('settings.memory.v2.tagLocal', 'Local')
                : t('settings.memory.v2.tagNotEnabled', 'Disabled')}
            </V2Tag>
          </div>
          <p className="mt-1 text-[12.5px] leading-4.5 text-muted-foreground">
            {t(
              'settings.memory.v2.layerScratchDesc',
              'Temporary memory for this session round, not written to shared storage.'
            )}
          </p>
        </div>
      </div>

      <V2Info tone="tint" className="flex items-start gap-2.5">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-ai-action-accent" />
        <span>
          {managedProject
            ? t(
                'settings.memory.v2.canManageProject',
                'PRBot manages "{{project}}". Management does not grant L3 read access automatically.',
                { project: managedProjectName ?? managedProject.projectKey }
              )
            : t(
                'settings.memory.v2.canManageNone',
                'Eligible as a PRBot; no project assigned yet.'
              )}
        </span>
      </V2Info>

      <details className="border-t border-border pt-4">
        <summary className="cursor-pointer list-none text-[13px] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          {t('settings.memory.v2.techIds', 'View technical IDs and live scopes')}
        </summary>
        <div className="mt-3 space-y-2.5">
          <div className="rounded-lg border border-border bg-card p-3 font-mono text-[12px] leading-5 text-muted-foreground">
            <div>provider: {providerId || '—'}</div>
            <div>bot: {bot.id}</div>
            <div>bank: {currentBankId}</div>
            <div>
              linkedProjectKeys: {linkedProjectKeys.length > 0 ? linkedProjectKeys.join(', ') : '—'}
            </div>
            <div>usage: {botUsageMode}</div>
            <div>botProvider: {botProviderId ?? '—'}</div>
          </div>
          {provider && externalOn ? (
            <BotMemoryScopeGrid
              target={target}
              botId={bot.id}
              providerId={provider.descriptor.id}
            />
          ) : (
            <p className="text-[12.5px] text-muted-foreground">
              {t(
                'settings.memory.v2.scopesUnavailable',
                'Enable external memory to read live scope permissions from the plugin.'
              )}
            </p>
          )}
        </div>
      </details>
    </div>
  )
}
