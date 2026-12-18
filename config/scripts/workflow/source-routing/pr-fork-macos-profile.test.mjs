import { expect, it } from 'vitest'
import {
  FORK_REPOSITORY,
  FORK_TARGET_BRANCH,
  PINNED_DESKTOP_VERSION,
  isForkMacosProfile
} from './pr-fork-macos-profile.mjs'
import { selectForkMacosTestFiles } from './pr-fork-macos-tests.mjs'

it('matches only the fork repository target branch', () => {
  expect(isForkMacosProfile({ repository: FORK_REPOSITORY, baseRef: FORK_TARGET_BRANCH })).toBe(
    true
  )
  expect(PINNED_DESKTOP_VERSION).toBe('1.4.312')
  expect(isForkMacosProfile({ repository: 'stablyai/orca', baseRef: FORK_TARGET_BRANCH })).toBe(
    false
  )
  expect(isForkMacosProfile({ repository: FORK_REPOSITORY, baseRef: 'main' })).toBe(false)
  expect(isForkMacosProfile({})).toBe(false)
})

it('selects changed unit tests and mandatory memory plus locale regressions', () => {
  const files = selectForkMacosTestFiles({
    changedFiles: [
      'config/scripts/workflow/source-routing/pr-code-change-scope.mjs',
      'config/scripts/workflow/source-routing/pr-fork-macos-profile.test.mjs'
    ]
  })
  expect(files).toContain('config/scripts/workflow/source-routing/pr-code-change-scope.test.mjs')
  expect(files).toContain('config/scripts/workflow/source-routing/pr-fork-macos-profile.test.mjs')
  expect(files).toContain('src/main/memory-providers/worker-memory-review.test.ts')
  expect(files).toContain(
    'src/renderer/src/components/settings/memory/MemoryProjectKbsSection.test.tsx'
  )
  expect(files).toContain('src/shared/bots/bot-memory-updated-note.test.ts')
  expect(files).toEqual([...files].sort())
})
