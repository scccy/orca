import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type DshMemoryGuardInput = {
  providerId: string
  disablePluginIds?: readonly string[]
  envFlags?: Readonly<Record<string, string>>
}

export type DshMemoryGuardPatchEntry =
  | { id: string; disabled: true }
  | { insert: { id: string; name: string }[] }

export const ORCA_EXTERNAL_MEMORY_MANAGED_ENV = 'ORCA_EXTERNAL_MEMORY_MANAGED'
export const ORCA_MEMORY_PROVIDER_ID_ENV = 'ORCA_MEMORY_PROVIDER_ID'
export const DSH_ORCA_MEMORY_MANAGED_ENV = 'DSH_ORCA_MEMORY_MANAGED'

/** Environment markers telling DSH and any external-memory DSH plugins that Orca owns memory lifecycle. */
export function buildDshMemoryGuardEnv(guard: DshMemoryGuardInput): Record<string, string> {
  return {
    [ORCA_EXTERNAL_MEMORY_MANAGED_ENV]: '1',
    [DSH_ORCA_MEMORY_MANAGED_ENV]: '1',
    [ORCA_MEMORY_PROVIDER_ID_ENV]: guard.providerId,
    ...guard.envFlags
  }
}

/** Cordis patch layers disabling conflicting DSH memory plugins and inserting Orca's guard marker. */
export function buildDshMemoryGuardPatch(
  guard: DshMemoryGuardInput,
  guardPluginPath: string
): DshMemoryGuardPatchEntry[] {
  const disableEntries: DshMemoryGuardPatchEntry[] = [
    ...new Set((guard.disablePluginIds ?? []).filter((id) => id.trim().length > 0))
  ].map((id) => ({ id, disabled: true as const }))
  return [...disableEntries, { insert: [{ id: 'orca-memory-guard', name: guardPluginPath }] }]
}

export function buildDshMemoryGuardPluginSource(guard: DshMemoryGuardInput): string {
  const payload = JSON.stringify({
    managedByOrca: true,
    providerId: guard.providerId,
    disabledPluginIds: [...(guard.disablePluginIds ?? [])]
  })
  return [
    `export const name = 'orca-memory-guard'`,
    `export function apply(ctx) {`,
    `  if (ctx && typeof ctx === 'object') {`,
    `    ctx.orcaMemoryGuard = ${payload}`,
    `  }`,
    `}`,
    ``
  ].join('\n')
}

export type PreparedDshMemoryGuard = {
  args: string[]
  env: Record<string, string>
  release: () => Promise<void>
}

export async function prepareDshMemoryGuardLaunch(
  guard: DshMemoryGuardInput,
  baseDir?: string
): Promise<PreparedDshMemoryGuard> {
  const dir = await mkdtemp(join(baseDir ?? tmpdir(), 'orca-dsh-memguard-'))
  const release = () => rm(dir, { recursive: true, force: true }).catch(() => undefined)
  try {
    const pluginPath = join(dir, 'orca-memory-guard.mjs')
    const patchPath = join(dir, 'orca-memory-guard.patch.json')
    const pluginSource = buildDshMemoryGuardPluginSource(guard)
    const patch = JSON.stringify(buildDshMemoryGuardPatch(guard, pluginPath))
    await writeFile(pluginPath, pluginSource, { mode: 0o600 })
    await writeFile(patchPath, patch, { mode: 0o600 })
    return {
      args: ['--patch', patchPath],
      env: buildDshMemoryGuardEnv(guard),
      release
    }
  } catch (error) {
    await release()
    throw error
  }
}

export async function prepareOptionalDshMemoryGuard(
  agent: string,
  readOnly: unknown,
  resolveGuard?: () => Promise<DshMemoryGuardInput | null>
): Promise<PreparedDshMemoryGuard | null> {
  if (agent !== 'dsh' || readOnly || !resolveGuard) {
    return null
  }
  const guard = await resolveGuard()
  return guard ? prepareDshMemoryGuardLaunch(guard) : null
}

export function composeDshMemoryGuardRelease(
  baseRelease: (() => Promise<void>) | undefined,
  guard: PreparedDshMemoryGuard | null
): (() => Promise<void>) | undefined {
  if (!guard) {
    return baseRelease
  }
  return () => Promise.allSettled([baseRelease?.(), guard.release()]).then(() => undefined)
}
