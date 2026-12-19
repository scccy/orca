import type { Translate } from './bot-drawer-model'
import type { Bot } from '../../../../../../shared/bot-types'
import type { MemoryProviderPrBotProject } from '../../../../../../shared/memory-providers'
import { V2Info } from './memory-v2-ui'

export function BankUnlinkConfirm({
  save,
  kbName,
  projectKey,
  managers,
  bots,
  t
}: {
  save: { error: string | null; unresolvedCount: number }
  kbName: string | undefined
  projectKey: string | null
  managers: MemoryProviderPrBotProject[]
  bots: readonly Bot[]
  t: Translate
}): React.JSX.Element {
  const managersText = managers
    .map((entry) => {
      const bot = bots.find((candidate) => candidate.id === entry.botId)
      return bot?.name || entry.botName || entry.botId
    })
    .join('、')
  return (
    <div className="space-y-3 text-[13px] leading-5 text-muted-foreground">
      <p>
        {t(
          'settings.memory.v2.unlinkAllConfirmBody',
          'This removes all read-only links from "{{name}}".',
          {
            name: kbName ?? projectKey ?? ''
          }
        )}{' '}
        {managers.length > 0
          ? t(
              'settings.memory.v2.unlinkAllConfirmManagers',
              'It also revokes manager authorization for {{managers}}; the shared knowledge base itself is kept.',
              { managers: managersText }
            )
          : t(
              'settings.memory.v2.unlinkAllConfirmKeep',
              'The shared knowledge base itself is kept.'
            )}
      </p>
      {save.unresolvedCount > 0 ? (
        <p data-testid="v2-bank-unresolved-note">
          {t(
            'settings.memory.v2.unlinkAllConfirmUnresolved',
            '{{count}} linked bot(s) not bound to this memory plugin are kept as-is.',
            { count: save.unresolvedCount }
          )}
        </p>
      ) : null}
      {save.error ? (
        <V2Info tone="warn">
          <p role="alert" className="break-words" data-testid="v2-bank-save-error">
            {save.error}
          </p>
        </V2Info>
      ) : null}
    </div>
  )
}
