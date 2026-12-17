import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildDshMemoryGuardEnv,
  buildDshMemoryGuardPatch,
  DSH_ORCA_MEMORY_MANAGED_ENV,
  ORCA_EXTERNAL_MEMORY_MANAGED_ENV,
  ORCA_MEMORY_PROVIDER_ID_ENV,
  prepareDshMemoryGuardLaunch
} from './dsh-memory-guard'

describe('dsh-memory-guard', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('builds anti-double-hook env markers and Cordis patch entries from provider metadata', () => {
    const env = buildDshMemoryGuardEnv({
      providerId: 'acme-memory',
      disablePluginIds: ['memory-plugin-hook', 'memory-plugin-hook', 'memory-auto-retain'],
      envFlags: { ACME_HOOK_DISABLED: '1' }
    })
    expect(env).toEqual({
      [ORCA_EXTERNAL_MEMORY_MANAGED_ENV]: '1',
      [DSH_ORCA_MEMORY_MANAGED_ENV]: '1',
      [ORCA_MEMORY_PROVIDER_ID_ENV]: 'acme-memory',
      ACME_HOOK_DISABLED: '1'
    })

    const patch = buildDshMemoryGuardPatch(
      {
        providerId: 'acme-memory',
        disablePluginIds: ['memory-plugin-hook', 'memory-plugin-hook', '  ']
      },
      '/tmp/orca-memory-guard.mjs'
    )
    expect(patch).toEqual([
      { id: 'memory-plugin-hook', disabled: true },
      { insert: [{ id: 'orca-memory-guard', name: '/tmp/orca-memory-guard.mjs' }] }
    ])
  })

  it('stages a temporary Cordis --patch file and guard plugin module and cleans up on release', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-dsh-guard-test-'))
    tempDirs.push(base)

    const prepared = await prepareDshMemoryGuardLaunch(
      {
        providerId: 'acme-memory',
        disablePluginIds: ['conflicting-hook'],
        envFlags: { CUSTOM_DISABLE: 'true' }
      },
      base
    )

    expect(prepared.args[0]).toBe('--patch')
    const patchPath = prepared.args[1]
    expect(existsSync(patchPath)).toBe(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test parses JSON it just serialized.
    const patchJson = JSON.parse(await readFile(patchPath, 'utf8')) as {
      id?: string
      disabled?: boolean
      insert?: { id: string; name: string }[]
    }[]
    expect(patchJson[0]).toEqual({ id: 'conflicting-hook', disabled: true })
    const insertedPath = patchJson[1]?.insert?.[0]?.name
    expect(insertedPath).toBeTruthy()
    expect(await readFile(insertedPath!, 'utf8')).toContain('orcaMemoryGuard')
    expect(prepared.env[ORCA_EXTERNAL_MEMORY_MANAGED_ENV]).toBe('1')
    expect(prepared.env.CUSTOM_DISABLE).toBe('true')

    await prepared.release()
    expect(existsSync(patchPath)).toBe(false)
  })
})
