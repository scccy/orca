import { useContext, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { BOT_MAX_MEMBERS } from '../../../../../shared/bots/bot-record-schemas'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsControlsOffContext, SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

async function savePeerAccess(
  update: Update,
  allowedPeerBotIds: string[] | null,
  onSaved: () => void,
  onDone: () => void
): Promise<void> {
  try {
    if (await update({ allowedPeerBotIds })) {
      onSaved()
    }
  } finally {
    onDone()
  }
}

export function BotPeerAccessSection({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const bots = useHostBots(bot.hostId, !controlsOff)
  const [draft, setDraft] = useState<{ limited: boolean; ids: string[] } | null>(null)
  const [saving, setSaving] = useState(false)
  const limited = draft?.limited ?? bot.allowedPeerBotIds !== undefined
  const ids = draft?.ids ?? bot.allowedPeerBotIds ?? []
  const peers = bots
    .filter((peer) => peer.id !== bot.id)
    .map((peer) => ({ id: peer.id, name: peer.name }))
  const known = new Set(peers.map((peer) => peer.id))
  for (const id of ids) {
    if (!known.has(id)) {
      peers.push({ id, name: id })
    }
  }

  async function submit(): Promise<void> {
    if (!draft || controlsOff || saving) {
      return
    }
    setSaving(true)
    await savePeerAccess(
      update,
      draft.limited ? draft.ids : null,
      () => setDraft(null),
      () => setSaving(false)
    )
  }

  const disabled = controlsOff || saving
  const label = t('bots.peerAccess.limit', 'Allow only selected bots')
  return (
    <SettingsInsetGroup
      title={t('bots.peerAccess.title', 'Bot collaboration')}
      action={
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={!draft || disabled}
          onClick={() => void submit()}
        >
          {t('bots.peerAccess.save', 'Save')}
        </Button>
      }
      foot={
        limited && peers.length === 0
          ? t('bots.peerAccess.empty', 'No other bots are available on this computer.')
          : undefined
      }
    >
      <SettingsInsetRow
        title={label}
        detail={t(
          'bots.peerAccess.detail',
          'Applies to incoming messages from other bots. With no selection, no other bot can ask. People are not affected.'
        )}
        wrapDetail
        end={
          <Switch
            aria-label={label}
            checked={limited}
            disabled={disabled}
            onCheckedChange={(checked) => setDraft({ limited: checked, ids })}
          />
        }
      />
      {limited
        ? peers.map((peer) => {
            const checked = ids.includes(peer.id)
            return (
              <SettingsInsetRow
                key={peer.id}
                title={peer.name}
                end={
                  <Checkbox
                    aria-label={peer.name}
                    checked={checked}
                    disabled={disabled || (!checked && ids.length >= BOT_MAX_MEMBERS)}
                    onCheckedChange={(selected) =>
                      setDraft({
                        limited: true,
                        ids:
                          selected === true ? [...ids, peer.id] : ids.filter((id) => id !== peer.id)
                      })
                    }
                  />
                }
              />
            )
          })
        : null}
    </SettingsInsetGroup>
  )
}
