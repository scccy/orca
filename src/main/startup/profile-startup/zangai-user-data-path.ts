import type { App } from 'electron'
import { join } from 'node:path'
import {
  ZANGAI_USER_DATA_DIR_NAME,
  isZangaiBuild
} from '../../../shared/app-lifecycle/identity/zangai-app-identity'
import { isPackagedZangaiApp } from './zangai-packaged-identity'

/** Separate userData keeps packaged orca葬爱版 single-instance locks isolated from official Orca. */
export function resolvePackagedAppUserDataPath(options: {
  isDev: boolean
  isZangaiBuild: boolean
  appDataPath: string
  hasUserDataDirSwitch?: boolean
}): string | null {
  if (options.isDev || options.hasUserDataDirSwitch || !options.isZangaiBuild) {
    return null
  }
  return join(options.appDataPath, ZANGAI_USER_DATA_DIR_NAME)
}

export function applyPackagedZangaiUserDataPath(
  hostApp: Pick<App, 'isPackaged' | 'getName' | 'getPath' | 'setPath' | 'commandLine'>,
  isDev: boolean
): void {
  const isZangai =
    isZangaiBuild() || isPackagedZangaiApp(hostApp.isPackaged, hostApp.getPath('exe'))
  const packagedUserDataPath = resolvePackagedAppUserDataPath({
    isDev,
    isZangaiBuild: isZangai,
    appDataPath: hostApp.getPath('appData'),
    hasUserDataDirSwitch: hostApp.commandLine.hasSwitch('user-data-dir')
  })
  if (packagedUserDataPath) {
    hostApp.setPath('userData', packagedUserDataPath)
  }
}
