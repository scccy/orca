import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parse } from 'yaml'
import { prCheckRunTitle, reusablePrCheckRun } from '../pr-admission/pr-ready-check-reuse.mjs'

const workflow = parse(readFileSync('.github/workflows/pr.yml', 'utf8'))
const verifyScript = workflow.jobs.verify.steps.find(
  (step) => step.name === 'Require successful checks'
).run

const baseline = {
  CODE_PATHS: 'success',
  SHOULD_RUN: 'true',
  PREFLIGHT: 'success',
  PREFLIGHT_QUALITY: 'success',
  TYPECHECK: 'success',
  PREFLIGHT_GENERATED: 'success',
  PREFLIGHT_RATCHETS: 'success',
  ORCAD_TERMINAL_SMOKE: 'success',
  STATIC_ANALYSIS_SHOULD_RUN: 'true',
  TYPECHECK_SHOULD_RUN: 'true',
  PREFLIGHT_SHOULD_RUN: 'true',
  XTERM_PATCH_SYNC: 'success',
  XTERM_PATCH_SYNC_SHOULD_RUN: 'true',
  FISH_TEST: 'skipped',
  TEST: 'skipped',
  TEST_SHOULD_RUN: 'false',
  MOBILE_WEB_APP: 'skipped',
  MOBILE_WEB_APP_SHOULD_RUN: 'false',
  CROSS_VERSION_WIRE: 'skipped',
  CROSS_VERSION_WIRE_SHOULD_RUN: 'false',
  MANAGED_HOOK_NODE18: 'skipped',
  MANAGED_HOOK_NODE18_SHOULD_RUN: 'false',
  PACKAGE: 'skipped',
  PACKAGE_SHOULD_RUN: 'false',
  PACKAGE_WINDOWS: 'skipped',
  PACKAGE_WINDOWS_SHOULD_RUN: 'false',
  PACKAGE_WINDOWS_TESTS: 'skipped',
  PACKAGE_WINDOWS_TESTS_SHOULD_RUN: 'false',
  DEPENDENCY_ISOLATION: 'skipped',
  DEPENDENCY_ISOLATION_SHOULD_RUN: 'false',
  FORK_UNIT_TESTS: 'success',
  FORK_UNIT_TESTS_SHOULD_RUN: 'true',
  MACOS_DESKTOP_BUILD: 'success',
  MACOS_DESKTOP_BUILD_SHOULD_RUN: 'true'
}

const forkRequired = [
  ['preflight', 'PREFLIGHT', 'PREFLIGHT_SHOULD_RUN'],
  ['preflight_quality', 'PREFLIGHT_QUALITY', 'STATIC_ANALYSIS_SHOULD_RUN'],
  ['typecheck', 'TYPECHECK', 'TYPECHECK_SHOULD_RUN'],
  ['preflight_generated', 'PREFLIGHT_GENERATED', 'STATIC_ANALYSIS_SHOULD_RUN'],
  ['preflight_ratchets', 'PREFLIGHT_RATCHETS', 'STATIC_ANALYSIS_SHOULD_RUN'],
  ['orcad_terminal_smoke', 'ORCAD_TERMINAL_SMOKE', 'STATIC_ANALYSIS_SHOULD_RUN'],
  ['xterm_patch_sync', 'XTERM_PATCH_SYNC', 'XTERM_PATCH_SYNC_SHOULD_RUN'],
  ['fork_unit_tests', 'FORK_UNIT_TESTS', 'FORK_UNIT_TESTS_SHOULD_RUN'],
  ['macos_desktop_build', 'MACOS_DESKTOP_BUILD', 'MACOS_DESKTOP_BUILD_SHOULD_RUN']
]

function runVerify(overrides = {}) {
  return spawnSync('bash', ['-c', verifyScript], {
    env: { PATH: process.env.PATH, ...baseline, ...overrides },
    encoding: 'utf8'
  })
}

it('passes the fork profile baseline with normal exclusions skipped', () => {
  const result = runVerify()
  expect(result.status, result.stdout + result.stderr).toBe(0)
})

it('fails the aggregate for every required job failure or unexpected skip', () => {
  for (const [name, resultVar] of forkRequired) {
    for (const result of ['failure', 'skipped']) {
      const run = runVerify({ [resultVar]: result })
      expect(run.status, `${name} ${result}`).not.toBe(0)
      expect(run.stdout).toContain(`${name}: expected success, got ${result}`)
    }
  }
})

it('keeps other branches independent of fork expectations', () => {
  const nonFork = {
    FORK_UNIT_TESTS: 'skipped',
    FORK_UNIT_TESTS_SHOULD_RUN: 'false',
    MACOS_DESKTOP_BUILD: 'skipped',
    MACOS_DESKTOP_BUILD_SHOULD_RUN: 'false',
    TEST: 'success',
    FISH_TEST: 'success',
    TEST_SHOULD_RUN: 'true',
    PACKAGE: 'success',
    PACKAGE_SHOULD_RUN: 'true'
  }
  const run = runVerify(nonFork)
  expect(run.status, run.stdout + run.stderr).toBe(0)
  const unexpected = runVerify({ ...nonFork, FORK_UNIT_TESTS: 'success' })
  expect(unexpected.status).not.toBe(0)
  expect(unexpected.stdout).toContain('fork_unit_tests: expected skipped, got success')
  for (const [name, resultVar] of [
    ['test', 'TEST'],
    ['fish_test', 'FISH_TEST'],
    ['package', 'PACKAGE']
  ]) {
    for (const result of ['failure', 'skipped']) {
      const run = runVerify({ ...nonFork, [resultVar]: result })
      expect(run.status, `${name} ${result}`).not.toBe(0)
      expect(run.stdout).toContain(`${name}: expected success, got ${result}`)
    }
  }
})

it('accepts readiness reuse only when all masked jobs are skipped', () => {
  const reused = {
    PREFLIGHT: 'skipped',
    PREFLIGHT_QUALITY: 'skipped',
    TYPECHECK: 'skipped',
    PREFLIGHT_GENERATED: 'skipped',
    PREFLIGHT_RATCHETS: 'skipped',
    ORCAD_TERMINAL_SMOKE: 'skipped',
    XTERM_PATCH_SYNC: 'skipped',
    STATIC_ANALYSIS_SHOULD_RUN: 'false',
    TYPECHECK_SHOULD_RUN: 'false',
    PREFLIGHT_SHOULD_RUN: 'false',
    XTERM_PATCH_SYNC_SHOULD_RUN: 'false',
    FORK_UNIT_TESTS: 'skipped',
    FORK_UNIT_TESTS_SHOULD_RUN: 'false',
    MACOS_DESKTOP_BUILD: 'skipped',
    MACOS_DESKTOP_BUILD_SHOULD_RUN: 'false'
  }
  const run = runVerify(reused)
  expect(run.status, run.stdout + run.stderr).toBe(0)
  const missingEvidence = runVerify({ ...reused, FORK_UNIT_TESTS_SHOULD_RUN: '' })
  expect(missingEvidence.status).not.toBe(0)
  expect(missingEvidence.stdout).toContain('fork_unit_tests: missing or invalid selection')
  const unexpectedRun = runVerify({ ...reused, FORK_UNIT_TESTS: 'success' })
  expect(unexpectedRun.status).not.toBe(0)
  expect(unexpectedRun.stdout).toContain('fork_unit_tests: expected skipped, got success')
})

it('masks fork outputs on reuse and requires matching workflow evidence for reuse', () => {
  const outputs = workflow.jobs.code_paths.outputs
  for (const key of ['fork_unit_tests', 'fork_macos_desktop']) {
    expect(outputs[key]).toContain("steps.readiness.outputs.reused != 'true'")
    expect(outputs[key]).toContain("steps.profile.outputs.fork_macos == 'true'")
  }
  expect(outputs.fork_macos).toContain('steps.profile.outputs.fork_macos')

  const identity = {
    number: 24,
    headSha: 'a'.repeat(40),
    sourceSha: 'b'.repeat(40),
    workflowSha: 'c'.repeat(40),
    runId: '100'
  }
  const run = {
    id: 99,
    path: '.github/workflows/pr.yml',
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    head_sha: identity.headSha,
    display_title: prCheckRunTitle(identity)
  }
  expect(reusablePrCheckRun([run], identity)).toBe(run)
  const oldWorkflow = {
    ...run,
    display_title: prCheckRunTitle({ ...identity, workflowSha: 'd'.repeat(40) })
  }
  expect(reusablePrCheckRun([oldWorkflow], identity)).toBeUndefined()
  expect(reusablePrCheckRun([{ ...run, conclusion: 'failure' }], identity)).toBeUndefined()
  expect(reusablePrCheckRun([{ ...run, id: 100 }], identity)).toBeUndefined()
})

it('keeps the fork profile pinned to the target repo and arm64 macOS build', () => {
  const profileStep = workflow.jobs.code_paths.steps.find((step) => step.id === 'profile')
  expect(profileStep.env).toEqual({
    PR_REPOSITORY: '${{ github.repository }}',
    PR_BASE_REF: '${{ github.base_ref }}'
  })
  expect(workflow.jobs).not.toHaveProperty('macos_unit_tests')
  expect(workflow.jobs.fork_unit_tests['runs-on']).toBe('ubuntu-24.04-arm')
  expect(workflow.jobs.verify.needs).toContain('fork_unit_tests')
  expect(workflow.jobs.verify.needs).toContain('macos_desktop_build')
  expect(workflow.jobs.verify.steps[0]['continue-on-error']).toBeUndefined()

  const desktop = workflow.jobs.macos_desktop_build
  expect(desktop['runs-on']).toBe('macos-15')
  const desktopText = JSON.stringify(desktop)
  expect(desktopText).toContain('darwin-arm64')
  expect(desktopText).toContain('--mac dir --arm64 --publish never')
  expect(desktopText).toContain('dist/mac-arm64/Orca.app')
  expect(desktopText).toContain('orca-node-runtime-mac-arm64-')
  expect(desktopText).toContain('electron-builder-mac-arm64-')
  expect(desktopText).not.toContain('darwin-x64')
  expect(desktopText).not.toContain('--x64')
  expect(desktopText).not.toContain('secrets.')
  expect(desktopText).not.toContain('CSC_')
})

it('keeps security scans and moves portable fork checks to Ubuntu', () => {
  const readWorkflow = (name) => parse(readFileSync(`.github/workflows/${name}`, 'utf8'))
  const cloud = readWorkflow('cloud-verify.yml')
  expect(cloud.jobs.containers.if).toBe(
    "github.event_name != 'pull_request' || github.event.pull_request.draft != true"
  )
  const perf = readWorkflow('performance-contracts.yml')
  expect(String(perf.jobs.contracts.if)).not.toContain('scccy/orca')
  const perfMatrix = String(perf.jobs.contracts.strategy.matrix)
  expect(perfMatrix).toContain('"ubuntu-latest"')
  expect(perfMatrix).toContain('"windows-latest"')
  const contractStep = perf.jobs.contracts.steps.find(
    (step) => step.name === 'Run operation-count and retention contracts'
  )
  expect(contractStep.if).toContain("github.base_ref == 'zangai-memory-1.4.312'")

  for (const [name, job, runner] of [
    ['journal-file-lock.yml', 'lock', 'ubuntu-24.04'],
    ['pi-owner-runtime.yml', 'runtime', 'ubuntu-latest'],
    ['pi-provider-runtime.yml', 'runtime', 'ubuntu-latest'],
    ['rust-native.yml', 'rust', 'ubuntu-24.04'],
    ['zcode-credential-contract.yml', 'credential-files', 'ubuntu-22.04']
  ]) {
    const parsed = readWorkflow(name)
    expect(String(parsed.jobs[job].if)).not.toContain('scccy/orca')
    const rawMatrix = parsed.jobs[job].strategy.matrix
    const matrix = typeof rawMatrix === 'string' ? rawMatrix : String(rawMatrix.os)
    expect(matrix).toContain('scccy/orca')
    expect(matrix).toContain(runner)
  }

  const server = readWorkflow('node-server-tests.yml')
  expect(String(server.jobs.persistence.if)).not.toContain('scccy/orca')
  const persistenceMatrix = String(server.jobs.persistence.strategy.matrix.os)
  expect(persistenceMatrix).toContain('ubuntu-24.04-arm')
  expect(String(server.jobs.mobile_web_bundle.if)).toContain('scccy/orca')
})
