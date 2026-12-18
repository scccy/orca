import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ZANGAI_APP_BUNDLE_REL,
  ZANGAI_EXECUTABLE_REL,
  createZangaiPackagerEnv,
  getZangaiCodesignArgs,
  getZangaiCodesignVerifyArgs,
  getZangaiElectronBuilderArgs,
  getZangaiLaunchCommands,
  getZangaiLipoArgs,
  parseBuildMacZangaiArgs,
  resolveZangaiBuildCommit,
  verifyLipoArm64Output
} from './build-mac-zangai-local.mjs'

const require = createRequire(import.meta.url)
const {
  resolveElectronBuilderProductName,
  resolveElectronBuilderPublish
} = require('./desktop-distribution/macos/zangai-product-name.cjs')
const electronBuilderConfig = require('../electron-builder.config.cjs')

describe('build-mac-zangai-local', () => {
  it('parses supported CLI flags and rejects unknown flags', () => {
    expect(parseBuildMacZangaiArgs([])).toEqual({ run: false, skipBuild: false })
    expect(parseBuildMacZangaiArgs(['--run', '--skip-build'])).toEqual({
      run: true,
      skipBuild: true
    })
    expect(parseBuildMacZangaiArgs(['--package-only'])).toEqual({
      run: false,
      skipBuild: true
    })
    expect(() => parseBuildMacZangaiArgs(['--dmg'])).toThrow(/Unknown option "--dmg"/)
  })

  it('disables certificate auto-discovery and strips signing credentials in packager env', () => {
    const env = createZangaiPackagerEnv(
      {
        PATH: '/usr/bin',
        CSC_LINK: 'secret',
        CSC_KEY_PASSWORD: 'secret',
        CSC_NAME: 'Developer ID',
        ORCA_BUILD_COMMIT: 'stale0000000'
      },
      'abc123def456'
    )
    expect(env.CSC_IDENTITY_AUTO_DISCOVERY).toBe('false')
    expect(env.ORCA_ZANGAI_BUILD).toBe('1')
    expect(env.ORCA_BUILD_COMMIT).toBe('abc123def456')
    expect(env.CSC_LINK).toBeUndefined()
    expect(env.CSC_KEY_PASSWORD).toBeUndefined()
    expect(env.CSC_NAME).toBeUndefined()
    expect(env.PATH).toBe('/usr/bin')
  })

  it('resolves the local build commit from HEAD rather than inheriting a stale commit', () => {
    const commit = resolveZangaiBuildCommit()
    expect(commit).toMatch(/^[0-9a-f]{12}$/)
    const env = createZangaiPackagerEnv({ ORCA_BUILD_COMMIT: 'stale0000000' })
    expect(env.ORCA_BUILD_COMMIT).toBe(commit)
  })

  it('assembles arm64 unpacked electron-builder, ad-hoc codesign, and lipo verification args', () => {
    expect(getZangaiElectronBuilderArgs()).toEqual([
      'exec',
      'electron-builder',
      '--config',
      'config/electron-builder.config.cjs',
      '--mac',
      '--arm64',
      '--dir'
    ])
    expect(getZangaiCodesignArgs(ZANGAI_APP_BUNDLE_REL)).toEqual([
      '--force',
      '--deep',
      '--sign',
      '-',
      'dist/mac-arm64/orca葬爱版.app'
    ])
    expect(getZangaiCodesignVerifyArgs(ZANGAI_APP_BUNDLE_REL)).toEqual([
      '--verify',
      '--deep',
      '--strict',
      'dist/mac-arm64/orca葬爱版.app'
    ])
    expect(getZangaiLipoArgs(ZANGAI_EXECUTABLE_REL)).toEqual([
      '-archs',
      'dist/mac-arm64/orca葬爱版.app/Contents/MacOS/orca葬爱版'
    ])
  })

  it('accepts arm64 lipo output and rejects universal or x64 binaries', () => {
    expect(verifyLipoArm64Output('arm64\n', ZANGAI_EXECUTABLE_REL)).toBe('arm64')
    expect(() => verifyLipoArm64Output('x86_64 arm64\n', ZANGAI_EXECUTABLE_REL)).toThrow(
      /Expected arm64 binary/
    )
    expect(() => verifyLipoArm64Output('', ZANGAI_EXECUTABLE_REL)).toThrow(/Expected arm64 binary/)
  })

  it('formats launch and stdout debug commands for dist/mac-arm64/orca葬爱版.app', () => {
    const commands = getZangaiLaunchCommands('/repo/orca')
    expect(commands.appBundlePath).toBe(resolve('/repo/orca', ZANGAI_APP_BUNDLE_REL))
    expect(commands.executablePath).toBe(resolve('/repo/orca', ZANGAI_EXECUTABLE_REL))
    expect(commands.openCommand).toBe(`open "${resolve('/repo/orca', ZANGAI_APP_BUNDLE_REL)}"`)
    expect(commands.debugCommand).toBe(`"${resolve('/repo/orca', ZANGAI_EXECUTABLE_REL)}"`)
  })

  it('uses orca葬爱版 on macOS or when ORCA_ZANGAI_BUILD=1 and Orca on Linux/Windows defaults', () => {
    expect(resolveElectronBuilderProductName('darwin', {})).toBe('orca葬爱版')
    expect(resolveElectronBuilderProductName('linux', {})).toBe('Orca')
    expect(resolveElectronBuilderProductName('win32', {})).toBe('Orca')
    expect(resolveElectronBuilderProductName('linux', { ORCA_ZANGAI_BUILD: '1' })).toBe(
      'orca葬爱版'
    )
  })

  it('drops publish on macOS/zangai builds while preserving default publish on Linux so FpmTarget writes package-type', () => {
    const defaultPublish = { provider: 'github', owner: 'stablyai', repo: 'orca' }
    expect(resolveElectronBuilderPublish('darwin', {}, defaultPublish)).toBeNull()
    expect(
      resolveElectronBuilderPublish('linux', { ORCA_ZANGAI_BUILD: '1' }, defaultPublish)
    ).toBeNull()
    expect(resolveElectronBuilderPublish('linux', {}, defaultPublish)).toEqual(defaultPublish)
    expect(electronBuilderConfig.mac.publish).toBeNull()
  })
})
