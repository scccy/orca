import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { MEMORY_HANDLERS } from './cli-handlers'

async function startMockKbEndpoint(): Promise<{
  endpoint: string
  queries: { kbId: string; query: string }[]
  close: () => Promise<void>
}> {
  const queries: { kbId: string; query: string }[] = []
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const url = req.url ?? '/'
    const match = /^\/v1\/default\/knowledge-banks\/([^/]+)\/search$/.exec(url)
    if (req.method === 'POST' && match) {
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const kbId = decodeURIComponent(match[1])
      const query =
        typeof parsed === 'object' &&
        parsed !== null &&
        'query' in parsed &&
        typeof parsed.query === 'string'
          ? parsed.query
          : ''
      queries.push({ kbId, query })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          results: [{ text: 'Shared KB rule: run pnpm check:changed before opening a PR.' }]
        })
      )
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    endpoint: `http://127.0.0.1:${port}`,
    queries,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe('orca memory CLI subcommands', () => {
  const tempDirs: string[] = []
  const closers: (() => Promise<void>)[] = []
  const originalExitCode = process.exitCode

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    process.exitCode = originalExitCode
    await Promise.all(closers.splice(0).map((fn) => fn()))
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('prints help output for memory group and subcommands without exposing internal bridge commands', async () => {
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })

    process.exitCode = undefined
    await runCliMain(['memory', '--help'], process.cwd())
    expect(process.exitCode).toBeUndefined()
    const groupOut = logs.join('\n')
    expect(groupOut).toContain('install')
    expect(groupOut).toContain('uninstall')
    expect(groupOut).toContain('status')
    expect(groupOut).not.toContain('bridge-mcp')

    logs.length = 0
    await runCliMain(['memory', 'install', '--help'], process.cwd())
    const installHelp = logs.join('\n')
    expect(installHelp).toContain('--targets <list>')
    expect(installHelp).toContain('--defer-in-orca')
    expect(installHelp).toContain('--provider <id>')

    logs.length = 0
    await runCliMain(['help', 'memory'], process.cwd())
    expect(logs.join('\n')).toContain('orca memory <command>')
  })

  it('exposes the PRBot project knowledge CLI entry and refuses use outside a PRBot chat', async () => {
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })
    await runCliMain(['memory', '--help'], process.cwd())
    expect(logs.join('\n')).toContain('project')
    logs.length = 0
    await runCliMain(['memory', 'project', '--help'], process.cwd())
    const projectHelp = logs.join('\n')
    expect(projectHelp).toContain('list')
    expect(projectHelp).toContain('list-kbs')
    expect(projectHelp).toContain('create-kb')
    expect(projectHelp).toContain('create')
    expect(projectHelp).toContain('bind')
    expect(projectHelp).toContain('--provider <id>')

    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '))
    })
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      errors.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      return true
    })
    const previousSession = process.env.ORCA_AGENT_SESSION_ID
    delete process.env.ORCA_AGENT_SESSION_ID
    try {
      process.exitCode = undefined
      await runCliMain(['memory', 'project', 'list', '--provider', 'fake-mem'], process.cwd())
      expect(process.exitCode).toBe(1)
      expect(errors.join('\n')).toContain("Run `orca memory project` from a PRBot's own chat.")
    } finally {
      if (previousSession === undefined) {
        delete process.env.ORCA_AGENT_SESSION_ID
      } else {
        process.env.ORCA_AGENT_SESSION_ID = previousSession
      }
    }
  })

  it('routes memory project actions through the injected PRBot session', async () => {
    const sessionId = '00000000-0000-4000-8000-0000000000e1'
    vi.stubEnv('ORCA_AGENT_SESSION_ID', sessionId)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const calls: unknown[][] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the injected RPC client surface used by these handlers.
    const client = {
      call: vi.fn(async (method: string, params: Record<string, unknown>) => {
        calls.push([method, params])
        return { result: { supported: true } }
      })
    } as unknown as Parameters<(typeof MEMORY_HANDLERS)[string]>[0]['client']
    const run = (entries: [string, string][]) =>
      MEMORY_HANDLERS['memory project']!({
        flags: new Map(entries),
        client,
        cwd: process.cwd(),
        json: true
      })
    const base = { providerId: 'fake-mem', callerSessionId: sessionId }
    await run([
      ['action', 'list-kbs'],
      ['provider', 'fake-mem']
    ])
    await run([
      ['action', 'create-kb'],
      ['provider', 'fake-mem']
    ])
    await run([
      ['action', 'list'],
      ['provider', 'fake-mem'],
      ['query', 'runbook']
    ])
    await run([
      ['action', 'create'],
      ['provider', 'fake-mem'],
      ['kb', 'kb-a'],
      ['title', 'Runbook'],
      ['content', 'Steps'],
      ['path', 'docs/runbook.md']
    ])
    await run([
      ['action', 'get'],
      ['provider', 'fake-mem'],
      ['document', 'doc-1']
    ])
    await run([
      ['action', 'update'],
      ['provider', 'fake-mem'],
      ['document', 'doc-1'],
      ['content', 'Updated']
    ])
    await run([
      ['action', 'delete'],
      ['provider', 'fake-mem'],
      ['document', 'doc-1']
    ])
    await run([
      ['action', 'bind'],
      ['provider', 'fake-mem'],
      ['kb', 'kb-a'],
      ['permission', 'ro']
    ])
    await run([
      ['action', 'bind'],
      ['provider', 'fake-mem'],
      ['kb', 'kb-a'],
      ['permission', 'rw'],
      ['bot', 'bot-b']
    ])
    await run([
      ['action', 'unbind'],
      ['provider', 'fake-mem'],
      ['kb', 'kb-a'],
      ['bot', 'bot-b']
    ])
    await run([
      ['action', 'delete-kb'],
      ['provider', 'fake-mem'],
      ['kb', 'kb-a']
    ])
    expect(calls).toEqual([
      ['memoryProviders.listProjectKbs', base],
      ['memoryProviders.createProjectKb', base],
      ['memoryProviders.listProjectDocuments', { ...base, query: 'runbook' }],
      [
        'memoryProviders.createProjectDocument',
        {
          ...base,
          kbId: 'kb-a',
          title: 'Runbook',
          content: 'Steps',
          path: 'docs/runbook.md'
        }
      ],
      ['memoryProviders.getProjectDocument', { ...base, documentId: 'doc-1' }],
      [
        'memoryProviders.updateProjectDocument',
        { ...base, documentId: 'doc-1', content: 'Updated' }
      ],
      ['memoryProviders.deleteProjectDocument', { ...base, documentId: 'doc-1' }],
      ['memoryProviders.bindProjectKb', { ...base, kbId: 'kb-a', permission: 'ro' }],
      [
        'memoryProviders.bindProjectKb',
        { ...base, kbId: 'kb-a', permission: 'rw', botId: 'bot-b' }
      ],
      ['memoryProviders.unbindProjectKb', { ...base, kbId: 'kb-a', botId: 'bot-b' }],
      ['memoryProviders.deleteProjectKb', { ...base, kbId: 'kb-a' }]
    ])
  })

  it('S08 routes memory dispatch with only the dispatch reference through the injected session', async () => {
    const sessionId = '00000000-0000-4000-8000-0000000000e2'
    vi.stubEnv('ORCA_AGENT_SESSION_ID', sessionId)
    const output: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      output.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      return true
    })
    const calls: unknown[][] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the injected RPC client surface used by these handlers.
    const client = {
      call: vi.fn(async (method: string, params: Record<string, unknown>) => {
        calls.push([method, params])
        return {
          result: {
            ok: true,
            botId: 'bot-a',
            dispatchId: 'dispatch-a',
            runId: 'run-1',
            worktreeId: 'W1',
            ctx: {
              botId: 'bot-a',
              botName: 'Bot Alpha',
              projectKey: 'proj',
              worktreeId: 'W1',
              runId: 'run-1',
              dispatchId: 'dispatch-a',
              caller: { kind: 'bot', id: 'bot-a' },
              sessionId,
              sessionRole: 'bot-chat',
              permissions: {
                botPrivate: 'rw',
                botProject: 'rw',
                projectShared: 'ro',
                sessionScratch: 'none'
              }
            },
            tools: {
              servers: [{ name: 'fake-mem', url: 'http://127.0.0.1:1/memory-mcp/fake-mem/mcp' }]
            }
          }
        }
      })
    } as unknown as Parameters<(typeof MEMORY_HANDLERS)[string]>[0]['client']
    await MEMORY_HANDLERS['memory dispatch']!({
      flags: new Map([['dispatch', 'dispatch-a']]),
      client,
      cwd: process.cwd(),
      json: true
    })
    expect(calls).toEqual([['memoryProviders.dispatchTools', { dispatchId: 'dispatch-a' }]])
    expect(JSON.parse(output.join(''))).toMatchObject({
      ok: true,
      ctx: { caller: { kind: 'bot', id: 'bot-a' }, permissions: { sessionScratch: 'none' } }
    })
    await expect(
      MEMORY_HANDLERS['memory dispatch']!({
        flags: new Map([['dispatch', 'dispatch-a']]),
        client,
        cwd: process.cwd(),
        json: false
      })
    ).resolves.toBeUndefined()
  })

  it('validates arguments, exits 1 on invalid flags, and rejects remote selectors', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

    const cases: string[][] = [
      ['memory', 'install', '--targets', 'invalid-target'],
      ['memory', 'install', '--targets', ''],
      ['memory', 'install', '--targets', 'dsh', '--targets', ''],
      ['memory', 'install', '--endpoint', 'ftp://not-http'],
      ['memory', 'bridge', '--target', 'claude', '--hook', 'unknown-hook'],
      ['memory', 'install', '--pairing-code', 'orca://pair?id=abc']
    ]

    for (const argv of cases) {
      process.exitCode = undefined
      await runCliMain(argv, process.cwd())
      expect(process.exitCode, argv.join(' ')).toBe(1)
    }
    expect(errSpy).toHaveBeenCalled()
  })

  it('installs idempotently across dsh & claude, defers under ORCA_STRUCTURED_SESSION=1, queries KB outside Orca, and uninstalls cleanly', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'orca-mem-cli-home-'))
    const dshHomeDir = join(homeDir, '.dsh')
    const projectDir = join(homeDir, 'project')
    tempDirs.push(homeDir)

    await mkdir(join(homeDir, '.claude'), { recursive: true })
    await mkdir(dshHomeDir, { recursive: true })
    await mkdir(projectDir, { recursive: true })
    await writeFile(join(dshHomeDir, 'cordis.yml'), 'plugins: {}\n', 'utf8')

    const mockKb = await startMockKbEndpoint()
    closers.push(mockKb.close)

    const stdoutLines: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdoutLines.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      return true
    })

    process.exitCode = undefined
    await runCliMain(
      [
        'memory',
        'install',
        '--targets',
        'dsh,claude',
        '--defer-in-orca',
        '--endpoint',
        mockKb.endpoint,
        '--home-dir',
        homeDir,
        '--dsh-home',
        dshHomeDir,
        '--json'
      ],
      projectDir
    )
    expect(process.exitCode).toBeUndefined()
    expect(JSON.parse(stdoutLines.join(''))).toMatchObject({
      results: [
        { target: 'dsh', changed: true },
        { target: 'claude', changed: true }
      ]
    })
    expect(existsSync(join(homeDir, '.orca', 'memory-bridge.json'))).toBe(true)
    expect(await readFile(join(homeDir, '.claude', 'settings.json'), 'utf8')).toContain(
      'orca memory bridge'
    )
    expect(await readFile(join(dshHomeDir, 'cordis.patch.yml'), 'utf8')).toContain(
      'orca-memory-bridge'
    )

    // Second install must be idempotent.
    stdoutLines.length = 0
    await runCliMain(
      [
        'memory',
        'install',
        '--targets',
        'dsh,claude',
        '--defer-in-orca',
        '--endpoint',
        mockKb.endpoint,
        '--home-dir',
        homeDir,
        '--dsh-home',
        dshHomeDir,
        '--json'
      ],
      projectDir
    )
    expect(JSON.parse(stdoutLines.join(''))).toMatchObject({
      results: [
        { target: 'dsh', changed: false },
        { target: 'claude', changed: false }
      ]
    })

    // Status reports both targets installed.
    stdoutLines.length = 0
    await runCliMain(
      [
        'memory',
        'status',
        '--targets',
        'dsh,claude',
        '--home-dir',
        homeDir,
        '--dsh-home',
        dshHomeDir,
        '--json'
      ],
      projectDir
    )
    expect(JSON.parse(stdoutLines.join(''))).toMatchObject({
      targets: [
        { target: 'dsh', installed: true },
        { target: 'claude', installed: true }
      ]
    })

    // ORCA_STRUCTURED_SESSION=1 silently defers bridge execution with zero stdout.
    vi.stubEnv('ORCA_STRUCTURED_SESSION', '1')
    stdoutLines.length = 0
    await runCliMain(
      [
        'memory',
        'bridge',
        '--target',
        'claude',
        '--hook',
        'prompt',
        '--prompt',
        'what are our PR checks?',
        '--cwd',
        projectDir,
        '--home-dir',
        homeDir
      ],
      projectDir
    )
    expect(stdoutLines.join('')).toBe('')
    expect(mockKb.queries).toHaveLength(0)

    // JSON mode confirms deferral explicitly.
    stdoutLines.length = 0
    await runCliMain(
      [
        'memory',
        'bridge',
        '--target',
        'claude',
        '--hook',
        'prompt',
        '--prompt',
        'what are our PR checks?',
        '--cwd',
        projectDir,
        '--home-dir',
        homeDir,
        '--json'
      ],
      projectDir
    )
    expect(JSON.parse(stdoutLines.join(''))).toMatchObject({ deferred: true })

    // Outside Orca structured sessions, bridge queries the shared KB endpoint.
    vi.stubEnv('ORCA_STRUCTURED_SESSION', '0')
    stdoutLines.length = 0
    await runCliMain(
      [
        'memory',
        'bridge',
        '--target',
        'claude',
        '--hook',
        'prompt',
        '--prompt',
        'what are our PR checks?',
        '--cwd',
        projectDir,
        '--home-dir',
        homeDir
      ],
      projectDir
    )
    expect(mockKb.queries).toHaveLength(1)
    expect(stdoutLines.join('')).toContain('pnpm check:changed')

    // Uninstall removes managed entries cleanly.
    stdoutLines.length = 0
    await runCliMain(
      [
        'memory',
        'uninstall',
        '--targets',
        'dsh,claude',
        '--home-dir',
        homeDir,
        '--dsh-home',
        dshHomeDir,
        '--json'
      ],
      projectDir
    )
    expect(JSON.parse(stdoutLines.join(''))).toMatchObject({
      results: [
        { target: 'dsh', changed: true },
        { target: 'claude', changed: true }
      ]
    })
  })
})
