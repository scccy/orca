import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ZANGAI_APP_ID } from '../../../shared/app-lifecycle/identity/zangai-app-identity'

const packagedIdentityCache = new Map<string, boolean>()

export function isPackagedZangaiApp(
  isPackaged: boolean,
  executablePath: string = process.execPath
): boolean {
  if (!isPackaged) {
    return false
  }
  const cached = packagedIdentityCache.get(executablePath)
  if (cached !== undefined) {
    return cached
  }
  try {
    const infoPath = join(dirname(dirname(executablePath)), 'Info.plist')
    const info = readFileSync(infoPath, 'utf8')
    const matched = new RegExp(
      `<key>CFBundleIdentifier</key>\\s*<string>${ZANGAI_APP_ID}</string>`
    ).test(info)
    packagedIdentityCache.set(executablePath, matched)
    return matched
  } catch {
    packagedIdentityCache.set(executablePath, false)
    return false
  }
}
