import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as CredentialFileIo from '../credentials/credential-file-io'
import { MemoryProviderConfigStore } from './memory-provider-config-store'

const stageState = vi.hoisted(() => ({ fail: false }))

vi.mock('../credentials/credential-file-io', async (importOriginal) => {
  const actual = await importOriginal<typeof CredentialFileIo>()
  return {
    ...actual,
    stageCredentialFile: async (
      ...args: Parameters<typeof actual.stageCredentialFile>
    ): ReturnType<typeof actual.stageCredentialFile> => {
      if (stageState.fail) {
        throw new Error('simulated stage failure')
      }
      return actual.stageCredentialFile(...args)
    }
  }
})

describe('ORCA-41/42 memory provider config store persistence review fixes', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    stageState.fail = false
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  const makeStore = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mem-config-store-'))
    tempDirs.push(dir)
    const path = join(dir, 'memory-providers', 'config.json')
    return { store: new MemoryProviderConfigStore(path), path }
  }

  it('keeps the default for a missing file and persists enable/disable across reloads', async () => {
    const { store, path } = await makeStore()
    expect(store.isTakeoverActiveSync()).toBe(false)
    expect((await store.getTakeover()).active).toBe(false)

    await store.setTakeover({ active: true })
    expect(store.isTakeoverActiveSync()).toBe(true)
    const enabledReload = new MemoryProviderConfigStore(path)
    expect(enabledReload.isTakeoverActiveSync()).toBe(true)
    expect((await enabledReload.getTakeover()).active).toBe(true)

    await enabledReload.setTakeover({ active: false })
    expect(enabledReload.isTakeoverActiveSync()).toBe(false)
    const disabledReload = new MemoryProviderConfigStore(path)
    expect(disabledReload.isTakeoverActiveSync()).toBe(false)
    expect((await disabledReload.getTakeover()).active).toBe(false)
  })

  it('publishes cache only after a successful write and preserves the last valid state on failure', async () => {
    const { store, path } = await makeStore()
    stageState.fail = true
    await expect(store.setTakeover({ active: true })).rejects.toThrow('simulated stage failure')
    expect(store.isTakeoverActiveSync()).toBe(false)
    const afterFailedEnable = new MemoryProviderConfigStore(path)
    expect(afterFailedEnable.isTakeoverActiveSync()).toBe(false)
    expect((await afterFailedEnable.getTakeover()).active).toBe(false)

    stageState.fail = false
    await store.setTakeover({ active: true })
    expect(store.isTakeoverActiveSync()).toBe(true)

    stageState.fail = true
    await expect(store.setTakeover({ active: false })).rejects.toThrow('simulated stage failure')
    expect(store.isTakeoverActiveSync()).toBe(true)
    const afterFailedDisable = new MemoryProviderConfigStore(path)
    expect(afterFailedDisable.isTakeoverActiveSync()).toBe(true)
    expect((await afterFailedDisable.getTakeover()).active).toBe(true)

    await expect(store.setEnabled('fake-mem', false)).rejects.toThrow('simulated stage failure')
    expect(store.isTakeoverActiveSync()).toBe(true)
    const raw = await readFile(path, 'utf8')
    expect(raw).toContain('"active": true')
  })

  it('does not treat existing config read or parse errors as an empty file to overwrite', async () => {
    const { store, path } = await makeStore()
    await store.setTakeover({ active: true })
    const broken = '{broken json'
    await writeFile(path, broken, 'utf8')

    await expect(store.getTakeover()).rejects.toThrow()
    await expect(store.setTakeover({ active: false })).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(broken)
    expect(store.isTakeoverActiveSync()).toBe(true)
    const fresh = new MemoryProviderConfigStore(path)
    await expect(fresh.getTakeover()).rejects.toThrow()
    expect(() => fresh.isTakeoverActiveSync()).toThrow()

    const invalidShape = JSON.stringify({
      version: 1,
      providers: {},
      takeover: { active: 'yes' }
    })
    await writeFile(path, invalidShape, 'utf8')
    await expect(store.getTakeover()).rejects.toThrow()
    await expect(store.setTakeover({ active: false })).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(invalidShape)
  })

  it('does not let a general read overwrite the last valid takeover cache and reloads after success', async () => {
    const { store, path } = await makeStore()
    await store.setTakeover({ active: true })
    expect(store.isTakeoverActiveSync()).toBe(true)

    await writeFile(path, JSON.stringify({ version: 1, providers: {} }), 'utf8')
    expect((await store.getTakeover()).active).toBe(false)
    expect(store.isTakeoverActiveSync()).toBe(true)

    await store.setMigration('fake-mem', 'bot-a', { status: 'cancelled', updatedAt: 1 })
    expect(store.isTakeoverActiveSync()).toBe(false)
    const reloaded = new MemoryProviderConfigStore(path)
    expect(reloaded.isTakeoverActiveSync()).toBe(false)
    expect((await reloaded.getTakeover()).active).toBe(false)
  })
})
