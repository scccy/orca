import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { hashGitCommonDirProjectKey, ScopeResolver } from './scope-resolver'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-a',
    name: 'Alpha',
    hostId: 'local',
    folder: 'alpha',
    folderWorkspaceId: 'ws-alpha',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-bot-a',
    projectId: 'proj-a',
    externalMemory: { on: true, providerId: 'mem' },
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides
  }
}

async function makeProjectFixture(overrides: Partial<Bot> = {}) {
  const base = await mkdtemp(join(tmpdir(), 'orca-scope-link-'))
  tempDirs.push(base)
  const repoDir = join(base, 'repo')
  await mkdir(repoDir, { recursive: true })
  const bot = makeBot(overrides)
  const deps = {
    bots: () => [bot],
    getProjects: () => [
      {
        id: 'proj-a',
        displayName: 'Project A',
        members: [{ id: 'm1', displayName: 'repo', kind: 'git' as const, repoId: 'repo-1' }],
        sourceRepoIds: ['repo-1']
      }
    ],
    getRepo: () => ({ id: 'repo-1', displayName: 'repo', path: repoDir }),
    resolveRealPath: async (path: string) => path,
    resolveGitCommonDir: async () => null
  }
  const input = {
    sessionId: 'chat-bot-a',
    workspaceId: 'folder:ws-alpha',
    launchDirectory: repoDir
  }
  return { repoDir, deps, input, bot }
}

describe('verified project links and role permission intersection', () => {
  it('requires verified provider links for normal bot roles and makes shared project knowledge read-only', async () => {
    const { repoDir, deps, input } = await makeProjectFixture({
      externalMemory: { on: true, providerId: 'mem', linkedProjectKeys: [] }
    })
    const unlinked = await new ScopeResolver({
      ...deps,
      resolveProjectLink: async () => null
    }).resolve(input, 'recall')
    expect(unlinked?.ctx.projectKey).toBe(repoDir)
    expect(unlinked?.ctx.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'rw'
    })

    const linkedKeys: string[] = []
    const linked = await new ScopeResolver({
      ...deps,
      resolveProjectLink: async (_bot, projectKey) => {
        linkedKeys.push(projectKey)
        return 'ro'
      }
    }).resolve(input, 'recall')
    expect(linkedKeys).toEqual([repoDir])
    expect(linked?.ctx.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'rw',
      projectShared: 'ro',
      sessionScratch: 'rw'
    })

    const lookAround = await new ScopeResolver({
      ...deps,
      resolveProjectLink: async () => 'ro'
    }).resolve({ ...input, sessionRole: 'look-around' })
    expect(lookAround?.ctx.permissions).toEqual({
      botPrivate: 'ro',
      botProject: 'ro',
      projectShared: 'ro',
      sessionScratch: 'none'
    })
  })

  it('does not trust stale linkedProjectKeys claims when the provider has no verified link', async () => {
    const { repoDir, deps, input } = await makeProjectFixture({
      externalMemory: {
        on: true,
        providerId: 'mem',
        linkedProjectKeys: ['stale-project']
      }
    })
    const resolveProjectLink = vi.fn(async () => {
      throw new Error('provider unavailable')
    })
    const resolved = await new ScopeResolver({ ...deps, resolveProjectLink }).resolve(
      input,
      'recall'
    )
    expect(resolveProjectLink).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'bot-a' }),
      repoDir
    )
    expect(resolved?.ctx.projectKey).toBe(repoDir)
    expect(resolved?.ctx.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'rw'
    })
  })

  it('requires the current project or an explicit linked key before sharing through a verified provider link', async () => {
    const fixture = await makeProjectFixture({
      projectId: undefined,
      externalMemory: { on: true, providerId: 'mem', linkedProjectKeys: [] }
    })
    const resolver = new ScopeResolver({
      ...fixture.deps,
      resolveProjectLink: async () => 'ro'
    })
    const nonOwn = await resolver.resolve(fixture.input, 'recall')
    expect(nonOwn?.ctx.projectKey).toBe(fixture.repoDir)
    expect(nonOwn?.ctx.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'rw'
    })

    fixture.bot.externalMemory = {
      on: true,
      providerId: 'mem',
      linkedProjectKeys: [fixture.repoDir]
    }
    const explicitlyLinked = await resolver.resolve(fixture.input, 'recall')
    expect(explicitlyLinked?.ctx.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'ro',
      sessionScratch: 'rw'
    })

    fixture.bot.externalMemory = { on: true, providerId: 'mem', linkedProjectKeys: [] }
    const revokedLink = await resolver.resolve(fixture.input, 'recall')
    expect(revokedLink?.ctx.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'rw'
    })

    fixture.bot.externalMemory = {
      on: true,
      providerId: 'mem',
      linkedProjectKeys: [fixture.repoDir]
    }
    const unlinked = await new ScopeResolver({
      ...fixture.deps,
      resolveProjectLink: async () => null
    }).resolve(fixture.input, 'recall')
    expect(unlinked?.ctx.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'rw'
    })
  })

  it('re-resolves directory identity after the same path changes repository', async () => {
    const fixture = await makeProjectFixture({
      projectId: undefined,
      externalMemory: { on: true, providerId: 'mem', linkedProjectKeys: [] }
    })
    const oldCommon = join(fixture.repoDir, '.git-old')
    const newCommon = join(fixture.repoDir, '.git-new')
    const oldKey = hashGitCommonDirProjectKey(oldCommon)
    const newKey = hashGitCommonDirProjectKey(newCommon)
    let currentCommon = oldCommon
    fixture.bot.externalMemory = {
      on: true,
      providerId: 'mem',
      linkedProjectKeys: [oldKey]
    }
    const resolver = new ScopeResolver({
      ...fixture.deps,
      resolveGitCommonDir: async () => currentCommon,
      resolveProjectLink: async (_bot, projectKey) =>
        projectKey === oldKey || projectKey === newKey ? 'ro' : null
    })
    const first = await resolver.resolve(fixture.input, 'recall')
    expect(first?.ctx.projectKey).toBe(oldKey)
    expect(first?.ctx.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'ro',
      sessionScratch: 'rw'
    })

    currentCommon = newCommon
    const second = await resolver.resolve(fixture.input, 'recall')
    expect(second?.ctx.projectKey).toBe(newKey)
    expect(second?.ctx.permissions).toEqual({
      botPrivate: 'rw',
      botProject: 'none',
      projectShared: 'none',
      sessionScratch: 'rw'
    })
    const directory = await resolver.resolveProjectKeyForDirectory(fixture.repoDir)
    expect(directory.projectKey).toBe(newKey)
  })
})
