export const ZANGAI_APP_NAME = 'orca葬爱版'
export const ZANGAI_APP_ID = 'com.scccy.orca.zangai'
export const ZANGAI_URL_SCHEME = 'orca-zangai'
export const ZANGAI_USER_DATA_DIR_NAME = 'orca-zangai-local-profile'

let packagedIdentity = false

export function setPackagedZangaiIdentity(value: boolean): void {
  packagedIdentity = value
}

export function isPackagedZangaiIdentity(): boolean {
  return packagedIdentity
}

export function isZangaiBuild(env: NodeJS.ProcessEnv = process.env): boolean {
  return process.env.ORCA_ZANGAI_BUILD === '1' || env.ORCA_ZANGAI_BUILD === '1'
}

export function isZangaiAppName(name: string | null | undefined): boolean {
  return name === ZANGAI_APP_NAME
}
