#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolvePnpmCliInvocation } from './tool-invocation/pnpm-cli-invocation.mjs'

export const ZANGAI_APP_NAME = 'orca葬爱版'
export const ZANGAI_APP_BUNDLE_REL = `dist/mac-arm64/${ZANGAI_APP_NAME}.app`
export const ZANGAI_EXECUTABLE_REL = `${ZANGAI_APP_BUNDLE_REL}/Contents/MacOS/${ZANGAI_APP_NAME}`

export function parseBuildMacZangaiArgs(argv = []) {
  const options = { run: false, skipBuild: false }
  for (const arg of argv) {
    if (arg === '--run') {
      options.run = true
    } else if (arg === '--skip-build' || arg === '--package-only') {
      options.skipBuild = true
    } else {
      throw new Error(
        `Unknown option "${arg}". Supported flags: --run, --skip-build, --package-only`
      )
    }
  }
  return options
}

export function resolveZangaiBuildCommit(repoRoot = process.cwd()) {
  try {
    const commit = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8'
    }).trim()
    return /^[0-9a-f]{12}$/.test(commit) ? commit : 'unknown'
  } catch {
    return 'unknown'
  }
}

export function createZangaiPackagerEnv(
  baseEnv = process.env,
  commit = resolveZangaiBuildCommit()
) {
  const buildCommit =
    commit && commit !== 'unknown' ? commit : baseEnv.ORCA_BUILD_COMMIT || baseEnv.GITHUB_SHA || ''
  const env = {
    ...baseEnv,
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    ORCA_ZANGAI_BUILD: '1',
    ...(buildCommit ? { ORCA_BUILD_COMMIT: buildCommit } : {})
  }
  delete env.CSC_LINK
  delete env.CSC_KEY_PASSWORD
  delete env.CSC_NAME
  return env
}

export function getZangaiElectronBuilderArgs() {
  return [
    'exec',
    'electron-builder',
    '--config',
    'config/electron-builder.config.cjs',
    '--mac',
    '--arm64',
    '--dir'
  ]
}

export function getZangaiCodesignArgs(appBundlePath) {
  return ['--force', '--deep', '--sign', '-', appBundlePath]
}

export function getZangaiCodesignVerifyArgs(appBundlePath) {
  return ['--verify', '--deep', '--strict', appBundlePath]
}

export function getZangaiLipoArgs(executablePath) {
  return ['-archs', executablePath]
}

export function verifyLipoArm64Output(output, executablePath) {
  const archs = output.trim()
  if (archs !== 'arm64') {
    throw new Error(
      `Expected arm64 binary at ${executablePath}, got "${archs || 'empty'}" from lipo -archs`
    )
  }
  return archs
}

export function getZangaiLaunchCommands(repoRoot = process.cwd()) {
  const appBundlePath = resolve(repoRoot, ZANGAI_APP_BUNDLE_REL)
  const executablePath = resolve(repoRoot, ZANGAI_EXECUTABLE_REL)
  return {
    appBundlePath,
    executablePath,
    openCommand: `open "${appBundlePath}"`,
    debugCommand: `"${executablePath}"`
  }
}

function runPnpm(args, env) {
  const { command, prefixArgs, shell } = resolvePnpmCliInvocation()
  execFileSync(command, [...prefixArgs, ...args], { env, shell, stdio: 'inherit' })
}

export function main(argv = process.argv.slice(2), repoRoot = process.cwd()) {
  if (process.platform !== 'darwin') {
    throw new Error(`build:mac:zangai only supports macOS (got ${process.platform})`)
  }
  const options = parseBuildMacZangaiArgs(argv)
  const packagerEnv = createZangaiPackagerEnv(process.env, resolveZangaiBuildCommit(repoRoot))
  const { appBundlePath, executablePath, openCommand, debugCommand } =
    getZangaiLaunchCommands(repoRoot)

  if (!options.skipBuild) {
    runPnpm(['run', 'build:desktop'], process.env)
    runPnpm(['run', 'build:native'], process.env)
    runPnpm(['run', 'ensure:electron-runtime'], process.env)
  }

  runPnpm(getZangaiElectronBuilderArgs(), packagerEnv)

  if (!existsSync(appBundlePath)) {
    throw new Error(`Expected packaged app bundle missing: ${appBundlePath}`)
  }
  if (!existsSync(executablePath)) {
    throw new Error(`Expected packaged executable missing: ${executablePath}`)
  }

  execFileSync('codesign', getZangaiCodesignArgs(appBundlePath), { stdio: 'inherit' })
  execFileSync('codesign', getZangaiCodesignVerifyArgs(appBundlePath), { stdio: 'inherit' })

  const lipoOutput = execFileSync('lipo', getZangaiLipoArgs(executablePath), {
    encoding: 'utf8'
  })
  const archs = verifyLipoArm64Output(lipoOutput, executablePath)

  console.log(`\n[build:mac:zangai] Packaged and ad-hoc signed (${archs}): ${appBundlePath}`)
  console.log(`[build:mac:zangai] Launch app:  ${openCommand}`)
  console.log(`[build:mac:zangai] Debug logs:  ${debugCommand}`)

  if (options.run) {
    console.log(`[build:mac:zangai] Launching with live stdout/stderr: ${executablePath}`)
    execFileSync(executablePath, [], { stdio: 'inherit' })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
