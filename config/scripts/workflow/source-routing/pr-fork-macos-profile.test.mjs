import { readFileSync } from 'node:fs'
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

it('covers S08 authorization and real Chinese and English setting assertions', () => {
  const review = readFileSync('src/main/memory-providers/worker-memory-review.test.ts', 'utf8')
  for (const name of [
    'registerS08T02AuthCases',
    'registerS08McpContractCases',
    'registerS08DispatchPermissionCases',
    'registerS08DispatchCredentialCases'
  ]) {
    expect(review).toContain(name)
  }
  expect(
    readFileSync(
      'src/main/memory-providers/worker-memory-s08-mcp-contract-scope.test-cases.ts',
      'utf8'
    )
  ).toContain('keeps an existing tool server beside the single memory relay server')
  expect(
    readFileSync('src/main/memory-providers/worker-memory-s08-t02-auth.test-cases.ts', 'utf8')
  ).toContain('decouples the user verifier caller from actorId')
  const settings = readFileSync(
    'src/renderer/src/components/settings/memory/MemoryProjectKbsSection.test.tsx',
    'utf8'
  )
  expect(settings).toContain("await setRendererUiLanguage('zh')")
  expect(settings).toContain('/项目 proj-a 尚无已授权的 PRBot/')
  expect(settings).toContain('/same Bot takes over the same still-running Orca terminal/')
  expect(settings).toContain('/同一 Bot 在同一个仍在运行的 Orca 终端上接续/')
})
