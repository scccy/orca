import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { ScopeResolver } from './scope-resolver'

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
  return { repoDir, deps, input }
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
})
