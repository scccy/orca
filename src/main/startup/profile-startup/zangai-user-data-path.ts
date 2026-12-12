import type { App } from 'electron'
import { join } from 'node:path'
import {
  ZANGAI_USER_DATA_DIR_NAME,
  isZangaiAppName
} from '../../../shared/app-lifecycle/identity/zangai-app-identity'

/** Separate userData keeps packaged orca葬爱版 single-instance locks isolated from official Orca. */
export function resolvePackagedAppUserDataPath(options: {
  isDev: boolean
  appName: string | null | undefined
  appDataPath: string
  hasUserDataDirSwitch?: boolean
}): string | null {
  if (options.isDev || options.hasUserDataDirSwitch || !isZangaiAppName(options.appName)) {
    return null
  }
  return join(options.appDataPath, ZANGAI_USER_DATA_DIR_NAME)
}

export function applyPackagedZangaiUserDataPath(
  hostApp: Pick<App, 'getName' | 'getPath' | 'setPath' | 'commandLine'>,
  isDev: boolean
): void {
  const packagedUserDataPath = resolvePackagedAppUserDataPath({
    isDev,
    appName: hostApp.getName(),
    appDataPath: hostApp.getPath('appData'),
    hasUserDataDirSwitch: hostApp.commandLine.hasSwitch('user-data-dir')
  })
  if (packagedUserDataPath) {
    hostApp.setPath('userData', packagedUserDataPath)
  }
}
