import { spawnSync } from 'node:child_process'
import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { discoverUnitFiles } from '../../ci/unit-selection/dependency-graph/ci-unit-files.mjs'
import {
  importerPattern,
  isUnitTestFile,
  selectImportingTests
} from '../../preflight/changed-checks/check-changed-direct-tests.mjs'

export const MANDATORY_TEST_PATTERNS = [
  'src/main/memory-providers/*.test.ts',
  'src/main/runtime/rpc/methods/memory-providers*.test.ts',
  'src/main/runtime/rpc/dispatch/bot-share-call-admission.test.ts',
  'src/main/bots/tool-relay/bot-tool-relay-memory-authorize.test.ts',
  'src/shared/bots/bot-memory-updated-note.test.ts',
  'src/renderer/src/components/settings/memory/*.test.tsx',
  'src/cli/memory/*.test.ts'
]

const CODE_EXTENSION = /\.[cm]?[jt]sx?$/
const TEST_GLOBS = [
  '*.test.ts',
  '*.test.tsx',
  '*.test.mts',
  '*.test.cts',
  '*.test.js',
  '*.test.mjs',
  '*.test.cjs',
  '*.test.jsx'
]

function normalizeFile(file) {
  return file.trim().replaceAll('\\', '/').replace(/^\.\//, '')
}

function selectMandatoryTests(root, unitSet) {
  const selected = []
  for (const pattern of MANDATORY_TEST_PATTERNS) {
    const matches = globSync(pattern, { cwd: root })
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => unitSet.has(file))
    if (matches.length === 0) {
      throw new Error(`Missing mandatory fork macOS regression tests for ${pattern}`)
    }
    selected.push(...matches)
  }
  return selected
}

function selectImportingUnitTests(root, sources, unitSet) {
  if (sources.length === 0) {
    return []
  }
  const grep = spawnSync(
    'git',
    ['grep', '-l', '-z', '-E', '-e', importerPattern(sources), '--', ...TEST_GLOBS],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
  if (grep.status !== 0 && grep.status !== 1) {
    throw new Error((grep.stderr || grep.error?.message || `git grep exited ${grep.status}`).trim())
  }
  const candidates = (grep.stdout ?? '')
    .split('\0')
    .filter((file) => unitSet.has(file))
    .map((file) => [file, readFileSync(path.join(root, file), 'utf8')])
  return selectImportingTests(sources, candidates)
}

export function selectForkMacosTestFiles({ changedFiles = [], root = process.cwd() } = {}) {
  const unitSet = new Set(discoverUnitFiles(root))
  const changed = [...new Set(changedFiles.map(normalizeFile).filter(Boolean))]
  const selected = new Set(selectMandatoryTests(root, unitSet))
  for (const file of changed) {
    if (unitSet.has(file) && isUnitTestFile(file)) {
      selected.add(file)
    }
  }
  const sources = changed.filter(
    (file) => !isUnitTestFile(file) && CODE_EXTENSION.test(file) && !file.startsWith('mobile/')
  )
  for (const file of selectImportingUnitTests(root, sources, unitSet)) {
    selected.add(file)
  }
  return [...selected].sort()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const changedFiles = readFileSync(0, 'utf8').split(/\r?\n/)
    for (const file of selectForkMacosTestFiles({ changedFiles })) {
      console.log(file)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
