import { app } from 'electron'
import { configureDevUserDataPath } from '../configure-process'
import { withholdSafeStorage } from '../../host/safe-storage-availability'
import { ZANGAI_PREVIEW_SECRET_STORAGE_DISABLED_REASON } from '../../host/credential-persistence-policy'
import { setPackagedZangaiIdentity } from '../../../shared/app-lifecycle/identity/zangai-app-identity'
import { isPackagedZangaiApp } from './zangai-packaged-identity'

export function applyZangaiPackagedPreflight(isDev: boolean): boolean {
  const isZangai = isPackagedZangaiApp(app.isPackaged, process.execPath)
  setPackagedZangaiIdentity(isZangai)
  configureDevUserDataPath(isDev)
  if (isZangai) {
    withholdSafeStorage(ZANGAI_PREVIEW_SECRET_STORAGE_DISABLED_REASON)
  }
  return isZangai
}
