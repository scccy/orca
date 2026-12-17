import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'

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
