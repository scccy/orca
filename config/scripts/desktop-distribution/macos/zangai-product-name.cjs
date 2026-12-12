const ZANGAI_PRODUCT_NAME = 'orca葬爱版'
const DEFAULT_PRODUCT_NAME = 'Orca'

/** Linux deb/rpm CI paths expect /opt/Orca; macOS and explicit zangai builds use orca葬爱版. */
function resolveElectronBuilderProductName(platform = process.platform, env = process.env) {
  return platform === 'darwin' || env.ORCA_ZANGAI_BUILD === '1'
    ? ZANGAI_PRODUCT_NAME
    : DEFAULT_PRODUCT_NAME
}

module.exports = {
  DEFAULT_PRODUCT_NAME,
  ZANGAI_PRODUCT_NAME,
  resolveElectronBuilderProductName
}
