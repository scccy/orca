import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { botNativeMemoryOn, type Bot } from '../../shared/bot-types'
import { localBotHomeFilesystem } from './bot-home'
import { createBotMemoryRecord } from './bot-memory-record'
import { tidyNowRefusal, tidyUpOwed, type BotTidyUpState } from './bot-memory-tidy-up'
import { buildBotPreamble, readBotPreamble } from './bot-preamble'
import { createBotTurnContext } from './bot-turn-context'

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-toggle',
    name: 'Nova',
    hostId: 'local',
    folder: 'nova',
    folderWorkspaceId: 'folder-nova',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    tidyUp: { on: true, every: 'night' },
    ...overrides
  }
}

describe('independent nativeMemory switch', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('defaults nativeMemory.on to true for backwards compatibility and skips MEMORY.md when false without deleting files', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-native-mem-'))
    tempDirs.push(home)
    await mkdir(join(home, 'memory'), { recursive: true })
    const memoryPath = join(home, 'MEMORY.md')
    const soulPath = join(home, 'SOUL.md')
    const topicPath = join(home, 'memory', 'decisions.md')
    await writeFile(soulPath, 'Act concisely and test thoroughly.')
    await writeFile(memoryPath, '- Secret fact: codename Helios.')
    await writeFile(topicPath, '- Kept decision on disk.')

    expect(botNativeMemoryOn(makeBot())).toBe(true)
    expect(botNativeMemoryOn(makeBot({ nativeMemory: { on: false } }))).toBe(false)

    const disabledBot = makeBot({ nativeMemory: { on: false } })
    const disabledPreamble = await readBotPreamble(localBotHomeFilesystem, disabledBot, home)
    expect(disabledPreamble).toContain('Act concisely')
    expect(disabledPreamble).not.toContain('codename Helios')
    expect(
      buildBotPreamble({
        name: 'Nova',
        agent: 'codex',
        soul: 'Soul body',
        memory: 'Memory body',
        nativeMemoryOn: false
      })
    ).not.toContain('Memory body')

    // Re-enabling immediately restores MEMORY.md without losing any disk content.
    expect(existsSync(memoryPath)).toBe(true)
    expect(existsSync(topicPath)).toBe(true)
    expect(await readFile(memoryPath, 'utf8')).toContain('codename Helios')

    const enabledPreamble = await readBotPreamble(
      localBotHomeFilesystem,
      makeBot({ nativeMemory: { on: true } }),
      home
    )
    expect(enabledPreamble).toContain('codename Helios')
  })

  it('skips turn-context MEMORY.md tracking and nightly tidy-up when nativeMemory.on is false', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-native-ctx-'))
    tempDirs.push(home)
    await mkdir(join(home, 'memory'), { recursive: true })
    await writeFile(join(home, 'SOUL.md'), 'Soul line')
    await writeFile(join(home, 'MEMORY.md'), '- Initial memory line.')
    await writeFile(join(home, 'memory', 'topic.md'), '- Topic line')

    let nativeEnabled = false
    const record = createBotMemoryRecord(localBotHomeFilesystem)
    const turnContext = createBotTurnContext(
      localBotHomeFilesystem,
      undefined,
      undefined,
      undefined,
      record,
      undefined,
      undefined,
      undefined,
      () => 'Nova',
      undefined,
      () => nativeEnabled
    )

    turnContext.launched(
      'sess-1',
      'bot-toggle',
      home,
      { soul: 'Soul line', memory: null },
      false,
      { block: 'rules', name: 'Nova', delivered: false, recorded: null, rebuilt: false },
      false
    )
    expect(record.version('bot-toggle')).toBe(0)

    await writeFile(join(home, 'MEMORY.md'), '- Updated while native memory is off.')
    const planWhileDisabled = await turnContext.plan(
      'sess-1',
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'hello' }]
      },
      null
    )
    expect(planWhileDisabled?.text ?? '').not.toContain('Updated while native memory is off')

    const disabledBot = makeBot({ nativeMemory: { on: false } })
    const emptyState: BotTidyUpState = { runs: [] }
    expect(tidyUpOwed(disabledBot, emptyState, Date.UTC(2026, 0, 10, 4, 0, 0))).toBe(false)
    expect(tidyNowRefusal(disabledBot, { running: false, busy: false })).toBe('unsupported')

    nativeEnabled = true
    expect(
      tidyUpOwed(
        makeBot({ nativeMemory: { on: true } }),
        emptyState,
        Date.UTC(2026, 0, 10, 4, 0, 0)
      )
    ).toBe(true)
    expect(
      tidyNowRefusal(makeBot({ nativeMemory: { on: true } }), { running: false, busy: false })
    ).toBeNull()
  })
})
