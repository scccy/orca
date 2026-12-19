import { pathToFileURL } from 'node:url'

export const FORK_REPOSITORY = 'scccy/orca'
export const FORK_TARGET_BRANCH = 'zangai-memory-1.4.312'
export const PINNED_DESKTOP_VERSION = '1.4.312'

export function isForkMacosProfile({ repository, baseRef } = {}) {
  return (
    typeof repository === 'string' &&
    repository === FORK_REPOSITORY &&
    typeof baseRef === 'string' &&
    baseRef === FORK_TARGET_BRANCH
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const forkMacos = isForkMacosProfile({
    repository: process.env.PR_REPOSITORY,
    baseRef: process.env.PR_BASE_REF
  })
  console.log(`fork_macos=${forkMacos}`)
}
