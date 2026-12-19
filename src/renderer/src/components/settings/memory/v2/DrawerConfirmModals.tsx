import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { uniquePerBotField } from './memory-v2-helpers'
import { V2Modal } from './memory-v2-ui'
import type { BotMemoryDrawerState } from './use-bot-memory-drawer'

export function DrawerConfirmModals({
  state,
  onClose
}: {
  state: BotMemoryDrawerState
  onClose: () => void
}): React.JSX.Element {
  const {
    t,
    discardOpen,
    setDiscardOpen,
    bankSwitchOpen,
    setBankSwitchOpen,
    rotateConfirmOpen,
    setRotateConfirmOpen,
    revokeConfirmOpen,
    setRevokeConfirmOpen,
    saving,
    provisioning,
    handleProvisionKey,
    performSave,
    hasAnyConfiguredSecret,
    schema,
    config,
    initialBankId,
    setRevokePending,
    setExternalOn
  } = state
  const uniqueField = uniquePerBotField(schema)
  const nextBankId = String(config[uniqueField?.key ?? ''] ?? '').trim() || initialBankId
  return (
    <>
      <V2Modal
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title={t('settings.memory.v2.discardTitle', 'Discard these changes?')}
        footer={
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => setDiscardOpen(false)}>
              {t('settings.memory.v2.keepEditing', 'Keep editing')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                setDiscardOpen(false)
                onClose()
              }}
            >
              {t('settings.memory.v2.discardAction', 'Discard changes')}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-5 text-muted-foreground">
          {t('settings.memory.v2.discardBody', 'Unsaved memory settings will be lost.')}
        </p>
      </V2Modal>

      <V2Modal
        open={bankSwitchOpen}
        onOpenChange={setBankSwitchOpen}
        title={t('settings.memory.v2.bankSwitchTitle', 'Switch memory bank?')}
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setBankSwitchOpen(false)}
            >
              {t('settings.memory.cancelAction', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="theme-accent"
              size="sm"
              disabled={saving}
              onClick={() => {
                setBankSwitchOpen(false)
                void performSave()
              }}
            >
              {t('settings.memory.v2.bankSwitchAction', 'Confirm switch')}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-5 text-muted-foreground">
          {t(
            'settings.memory.v2.bankSwitchBody',
            'After saving, this bot will use the new memory bank ID "{{bank}}". Project read-only permissions follow the memory bank; existing project links on the old bank stay unchanged.',
            { bank: nextBankId }
          )}
        </p>
      </V2Modal>

      <V2Modal
        open={rotateConfirmOpen}
        onOpenChange={setRotateConfirmOpen}
        title={
          hasAnyConfiguredSecret
            ? t('settings.memory.v2.rotateConfirmTitle', 'Rotate dedicated key?')
            : t('settings.memory.v2.generateConfirmTitle', 'Generate dedicated key?')
        }
        busy={provisioning}
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={provisioning}
              onClick={() => setRotateConfirmOpen(false)}
            >
              {t('settings.memory.cancelAction', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="theme-accent"
              size="sm"
              disabled={provisioning}
              onClick={() => {
                setRotateConfirmOpen(false)
                void handleProvisionKey(hasAnyConfiguredSecret)
              }}
            >
              {provisioning ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {hasAnyConfiguredSecret
                ? t('settings.memory.v2.rotateKey', 'Rotate key')
                : t('settings.memory.v2.generateKeyAction', 'Generate key')}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-5 text-muted-foreground">
          {t(
            'settings.memory.v2.rotateConfirmBody',
            'The new key takes effect after you save. The old key stops working; Workers using memory need new terminals.'
          )}
        </p>
      </V2Modal>

      <V2Modal
        open={revokeConfirmOpen}
        onOpenChange={setRevokeConfirmOpen}
        title={t('settings.memory.v2.revokeConfirmTitle', 'Revoke external memory authorization?')}
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setRevokeConfirmOpen(false)}
            >
              {t('settings.memory.cancelAction', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                setRevokeConfirmOpen(false)
                setRevokePending(true)
                setExternalOn(false)
              }}
            >
              {t('settings.memory.v2.revokeAuthorization', 'Revoke authorization')}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-5 text-muted-foreground">
          {t(
            'settings.memory.v2.revokeConfirmBody',
            "After saving, this bot's dedicated key is removed and external memory is turned off. Existing data is kept."
          )}
        </p>
      </V2Modal>
    </>
  )
}
