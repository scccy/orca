const ZANGAI_PRODUCT_NAME = 'orca葬爱版'
const DEFAULT_PRODUCT_NAME = 'Orca'

function isZangaiBuildTarget(platform = process.platform, env = process.env) {
  return platform === 'darwin' || env.ORCA_ZANGAI_BUILD === '1'
}

/** Linux deb/rpm CI paths expect /opt/Orca; macOS and explicit zangai builds use orca葬爱版. */
function resolveElectronBuilderProductName(platform = process.platform, env = process.env) {
  return isZangaiBuildTarget(platform, env) ? ZANGAI_PRODUCT_NAME : DEFAULT_PRODUCT_NAME
}

/** macOS/zangai builds omit publish so no app-update.yml is emitted; Linux deb/rpm need publish non-null so FpmTarget writes package-type. */
function resolveElectronBuilderPublish(
  platform = process.platform,
  env = process.env,
  defaultPublish = null
) {
  return isZangaiBuildTarget(platform, env) ? null : defaultPublish
}

module.exports = {
  DEFAULT_PRODUCT_NAME,
  ZANGAI_PRODUCT_NAME,
  isZangaiBuildTarget,
  resolveElectronBuilderProductName,
  resolveElectronBuilderPublish
}
