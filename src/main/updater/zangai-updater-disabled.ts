import { app } from 'electron'
import { isZangaiAppName } from '../../shared/app-lifecycle/identity/zangai-app-identity'

/** Packaged fork builds must never auto-update onto official stablyai/orca releases. */
export function isForkAutoUpdateDisabled(): boolean {
  return Boolean(
    app.isPackaged && typeof app.getName === 'function' && isZangaiAppName(app.getName())
  )
}
