import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const electronState = vi.hoisted(() => ({
  isPackaged: true,
  appName: 'orca葬爱版',
  appDataPath: '/Users/tester/Library/Application Support',
  userDataPath: '/Users/tester/Library/Application Support/orca葬爱版',
  userDataDirSwitch: false,
  setPath: vi.fn((key: string, value: string) => {
    if (key === 'userData') {
      electronState.userDataPath = value
    }
  })
}))

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return electronState.isPackaged
    },
    getName: () => electronState.appName,
    getPath: (key: string) =>
      key === 'appData' ? electronState.appDataPath : electronState.userDataPath,
    setPath: electronState.setPath,
    commandLine: {
      hasSwitch: (name: string) => name === 'user-data-dir' && electronState.userDataDirSwitch,
      getSwitchValue: () => '',
      appendSwitch: vi.fn()
    },
    disableHardwareAcceleration: vi.fn(),
    on: vi.fn()
  }
}))

import { configureDevUserDataPath } from '../configure-process'
import { resolvePackagedAppUserDataPath } from './zangai-user-data-path'
import { isForkAutoUpdateDisabled } from '../../updater/zangai-updater-disabled'
import { getDevInstanceIdentity } from './dev-instance-identity'
import { profileStateRoot } from '../../bots/profile-state-root'
import { botsRootFolder } from '../../bots/bot-home'

describe('orca葬爱版 packaged identity and userData isolation', () => {
  beforeEach(() => {
    electronState.isPackaged = true
    electronState.appName = 'orca葬爱版'
    electronState.appDataPath = '/Users/tester/Library/Application Support'
    electronState.userDataPath = '/Users/tester/Library/Application Support/orca葬爱版'
    electronState.userDataDirSwitch = false
    electronState.setPath.mockClear()
    delete process.env.ORCA_DEV_USER_DATA_PATH
    delete process.env.ORCA_E2E_USER_DATA_DIR
    process.env.ORCA_ZANGAI_BUILD = '1'
  })

  it('redirects packaged builds even when Electron reports the embedded name orca', () => {
    electronState.appName = 'orca'
    configureDevUserDataPath(false)
    expect(electronState.setPath).toHaveBeenCalledWith(
      'userData',
      join('/Users/tester/Library/Application Support', 'orca-zangai-local-profile')
    )

    electronState.setPath.mockClear()
    delete process.env.ORCA_ZANGAI_BUILD
    electronState.appName = 'Orca'
    configureDevUserDataPath(false)
    expect(electronState.setPath).not.toHaveBeenCalled()

    electronState.setPath.mockClear()
    electronState.isPackaged = false
    electronState.appName = 'orca'
    configureDevUserDataPath(true)
    expect(electronState.setPath).toHaveBeenCalledWith(
      'userData',
      join('/Users/tester/Library/Application Support', 'orca-dev')
    )
  })

  it('respects an explicit --user-data-dir switch on packaged builds', () => {
    expect(
      resolvePackagedAppUserDataPath({
        isDev: false,
        isZangaiBuild: true,
        appDataPath: '/Users/tester/Library/Application Support',
        hasUserDataDirSwitch: true
      })
    ).toBeNull()
  })

  it('keeps profile state and Bot data inside the isolated package profile', () => {
    const paths = {
      userData: join('/Users/tester/Library/Application Support', 'orca-zangai-local-profile'),
      appData: '/Users/tester/Library/Application Support',
      home: '/Users/tester'
    }
    expect(profileStateRoot(paths)).toBe(paths.userData)
    expect(botsRootFolder(paths)).toBe(join(paths.userData, 'bots'))
  })

  it('retains orca葬爱版 appName and com.scccy.orca.zangai bundle identity when packaged', () => {
    expect(getDevInstanceIdentity(false, {}, 'orca葬爱版')).toMatchObject({
      name: 'orca葬爱版',
      appName: 'orca葬爱版',
      isDev: false,
      appUserModelId: 'com.scccy.orca.zangai'
    })
    expect(getDevInstanceIdentity(false, {}, 'Orca')).toMatchObject({
      name: 'Orca',
      appName: 'Orca',
      isDev: false,
      appUserModelId: 'com.stablyai.orca'
    })
  })

  it('disables upstream auto-updates only for packaged orca葬爱版', () => {
    expect(isForkAutoUpdateDisabled()).toBe(true)

    electronState.appName = 'Orca'
    expect(isForkAutoUpdateDisabled()).toBe(false)

    electronState.appName = 'orca葬爱版'
    electronState.isPackaged = false
    expect(isForkAutoUpdateDisabled()).toBe(false)
  })
})
