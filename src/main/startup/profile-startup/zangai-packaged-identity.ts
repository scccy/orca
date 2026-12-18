import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ZANGAI_APP_ID } from '../../../shared/app-lifecycle/identity/zangai-app-identity'

export function isPackagedZangaiApp(
  isPackaged: boolean,
  executablePath: string = process.execPath
): boolean {
  if (!isPackaged) {
    return false
  }
  try {
    const infoPath = join(dirname(dirname(executablePath)), 'Info.plist')
    const info = readFileSync(infoPath, 'utf8')
    return new RegExp(`<key>CFBundleIdentifier</key>\\s*<string>${ZANGAI_APP_ID}</string>`).test(
      info
    )
  } catch {
    return false
  }
}
