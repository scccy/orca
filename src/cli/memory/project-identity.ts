import { runProcessSync } from '@orca/process-host'
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { basename, isAbsolute, resolve } from 'node:path'

export type ResolvedProjectIdentity = {
  projectKey: string
  kbId: string
  repoName: string
  commonDir?: string
  isGitRepo: boolean
}

function slugifyName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'workspace'
  )
}

function shortHash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 8)
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return resolve(target)
  }
}

export function shouldDeferInOrca(
  env: NodeJS.ProcessEnv = process.env,
  deferInOrca = true
): boolean {
  return deferInOrca && env.ORCA_STRUCTURED_SESSION === '1'
}

export function resolveProjectIdentityFromCwd(cwd: string): ResolvedProjectIdentity {
  const resolvedCwd = safeRealpath(cwd)
  try {
    const result = runProcessSync({
      program: 'git',
      args: ['rev-parse', '--git-common-dir'],
      cwd: resolvedCwd,
      timeoutMs: 3000
    })
    const rawCommonDir = result.code === 0 ? result.stdout.trim() : ''
    if (rawCommonDir) {
      const commonDir = safeRealpath(
        isAbsolute(rawCommonDir) ? rawCommonDir : resolve(resolvedCwd, rawCommonDir)
      )
      const parentName = basename(resolve(commonDir, '..'))
      const repoName = basename(commonDir) === '.git' ? parentName : basename(commonDir)
      const projectKey = `${slugifyName(repoName)}-${shortHash(commonDir)}`
      return {
        projectKey,
        kbId: `kb::proj::${projectKey}`,
        repoName,
        commonDir,
        isGitRepo: true
      }
    }
  } catch {
    // Not a git repository or git unavailable; fall back to cwd identity.
  }

  const folderName = basename(resolvedCwd) || 'workspace'
  const projectKey = `${slugifyName(folderName)}-${shortHash(resolvedCwd)}`
  return {
    projectKey,
    kbId: `kb::proj::${projectKey}`,
    repoName: folderName,
    isGitRepo: false
  }
}
