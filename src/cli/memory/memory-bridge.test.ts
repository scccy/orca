import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getMemoryBridgeStatus,
  installMemoryBridge,
  resolveProjectIdentityFromCwd,
  runMemoryBridgeHook,
  uninstallMemoryBridge,
  type MemoryBridgeBackend
} from './index'

describe('orca multi-cli memory bridge', () => {
  let rootDir: string
  let homeDir: string
  let dshHomeDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-mem-bridge-'))
    homeDir = join(rootDir, 'home')
    dshHomeDir = join(homeDir, '.dsh')
    mkdirSync(homeDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('installs and uninstalls idempotently across all 5 CLIs while preserving user configs', () => {
    // Seed existing user configurations that must not be destroyed
    mkdirSync(join(homeDir, '.claude'), { recursive: true })
    writeFileSync(
      join(homeDir, '.claude', 'settings.json'),
      JSON.stringify({
        theme: 'dark',
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo user-hook' }] }] }
      })
    )
    writeFileSync(
      join(homeDir, '.claude.json'),
      JSON.stringify({ mcpServers: { 'user-mcp': { command: 'node', args: ['u.js'] } } })
    )
    mkdirSync(join(homeDir, '.codex'), { recursive: true })
    writeFileSync(
      join(homeDir, '.codex', 'config.toml'),
      'model = "gpt-5"\n\n[mcp_servers.custom]\ncommand = "echo"\n'
    )
    mkdirSync(join(homeDir, '.cursor'), { recursive: true })
    writeFileSync(
      join(homeDir, '.cursor', 'hooks.json'),
      JSON.stringify({ version: 1, hooks: { stop: [{ command: 'echo cursor-user' }] } })
    )
    mkdirSync(join(homeDir, '.gemini', 'config'), { recursive: true })
    writeFileSync(
      join(homeDir, '.gemini', 'config', 'hooks.json'),
      JSON.stringify({ PreInvocation: [{ command: 'echo agy-user' }] })
    )

    const first = installMemoryBridge({
      targets: ['dsh', 'claude', 'codex', 'agy', 'cursor'],
      deferInOrca: true,
      homeDir,
      dshHomeDir
    })
    expect(first.results.every((r) => r.installed && r.changed)).toBe(true)

    // Second install must be idempotent (changed === false)
    const second = installMemoryBridge({
      targets: ['dsh', 'claude', 'codex', 'agy', 'cursor'],
      deferInOrca: true,
      homeDir,
      dshHomeDir
    })
    expect(second.results.every((r) => r.installed && !r.changed)).toBe(true)

    const status = getMemoryBridgeStatus({ homeDir, dshHomeDir })
    expect(status.targets.every((t) => t.installed)).toBe(true)

    // User entries remain intact alongside Orca bridge entries
    const claudeSettings = JSON.parse(
      readFileSync(join(homeDir, '.claude', 'settings.json'), 'utf8')
    )
    expect(claudeSettings.theme).toBe('dark')
    expect(claudeSettings.hooks.SessionStart).toHaveLength(2)

    const claudeMcp = JSON.parse(readFileSync(join(homeDir, '.claude.json'), 'utf8'))
    expect(Object.keys(claudeMcp.mcpServers)).toEqual(['user-mcp', 'orca-memory-bridge'])

    const codexToml = readFileSync(join(homeDir, '.codex', 'config.toml'), 'utf8')
    expect(codexToml).toContain('model = "gpt-5"')
    expect(codexToml).toContain('[mcp_servers.orca_memory_bridge]')

    // Uninstall removes only Orca entries
    const uninstalled = uninstallMemoryBridge({ homeDir, dshHomeDir })
    expect(uninstalled.results.every((r) => r.removed)).toBe(true)

    const claudeAfter = JSON.parse(readFileSync(join(homeDir, '.claude', 'settings.json'), 'utf8'))
    expect(claudeAfter.hooks.SessionStart).toHaveLength(1)
    expect(JSON.stringify(claudeAfter)).not.toContain('orca-memory-bridge')

    const codexTomlAfter = readFileSync(join(homeDir, '.codex', 'config.toml'), 'utf8')
    expect(codexTomlAfter).toContain('model = "gpt-5"')
    expect(codexTomlAfter).not.toContain('ORCA_MEMORY_BRIDGE_START')
  })

  it('detects official Hindsight/OpenViking dsh conflicts and safely defers & restores on uninstall', () => {
    mkdirSync(dshHomeDir, { recursive: true })
    const cordisPath = join(dshHomeDir, 'cordis.patch.yml')
    const officialBlock = [
      '# HINDSIGHT_CODING_AGENTS_DSH_START',
      '- insert:',
      '    - id: hindsight',
      '      name: "file:///Users/test/.dsh/dsh.js"',
      '# HINDSIGHT_CODING_AGENTS_DSH_END',
      '- insert:',
      '    - id: openviking-memory',
      '      name: "openviking"'
    ].join('\n')
    writeFileSync(cordisPath, `${officialBlock}\n`)

    // Without --defer-official-dsh, reports conflicts clearly
    const warned = installMemoryBridge({ targets: ['dsh'], homeDir, dshHomeDir })
    expect(warned.conflicts.map((c) => c.plugin)).toEqual(['hindsight-official', 'openviking'])
    expect(warned.conflicts.every((c) => !c.deferred)).toBe(true)
    expect(warned.results[0].warnings[0]).toContain('conflicting memory plugin')

    // With --defer-official-dsh, wraps conflicts in reversible deferred markers
    const deferred = installMemoryBridge({
      targets: ['dsh'],
      deferOfficialDsh: true,
      homeDir,
      dshHomeDir
    })
    expect(deferred.conflicts.every((c) => c.deferred)).toBe(true)
    const contentAfterInstall = readFileSync(cordisPath, 'utf8')
    expect(contentAfterInstall).toContain('# ORCA_MEMORY_DEFERRED_START')
    expect(contentAfterInstall).toContain('# ORCA_MEMORY_BRIDGE_START')

    // Uninstall restores original official entries cleanly
    const uninstalled = uninstallMemoryBridge({ targets: ['dsh'], homeDir, dshHomeDir })
    expect(uninstalled.results[0].restoredConflicts).toBeGreaterThan(0)
    const contentAfterUninstall = readFileSync(cordisPath, 'utf8')
    expect(contentAfterUninstall).toContain('# HINDSIGHT_CODING_AGENTS_DSH_START')
    expect(contentAfterUninstall).not.toContain('# ORCA_MEMORY_BRIDGE_START')
    expect(contentAfterUninstall).not.toContain('# ORCA_MEMORY_DEFERRED_START')
  })

  it('silently defers when ORCA_STRUCTURED_SESSION=1 and activates outside Orca with shared worktree projectKey', async () => {
    const queryContext = vi.fn(async () => 'Shared knowledge hit')
    const retainTurn = vi.fn(async () => true)
    const backend: MemoryBridgeBackend = { queryContext, retainTurn }

    // Inside Orca structured session -> strict silent no-op
    const deferred = await runMemoryBridgeHook(
      {
        event: 'prompt',
        target: 'claude',
        cwd: rootDir,
        prompt: 'What is our CI rule?',
        env: { ORCA_STRUCTURED_SESSION: '1' },
        homeDir
      },
      backend
    )
    expect(deferred).toEqual({
      deferred: true,
      reason: 'ORCA_STRUCTURED_SESSION=1: yielding memory lifecycle to Orca Main'
    })
    expect(queryContext).not.toHaveBeenCalled()

    // Outside Orca across two git worktrees -> resolves identical projectKey & kbId
    const mainRepo = join(rootDir, 'repo-main')
    const worktreeRepo = join(rootDir, 'repo-wt')
    mkdirSync(mainRepo, { recursive: true })
    execFileSync('git', ['init'], { cwd: mainRepo, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: mainRepo })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: mainRepo })
    writeFileSync(join(mainRepo, 'README.md'), 'hello\n')
    execFileSync('git', ['add', '.'], { cwd: mainRepo, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: mainRepo, stdio: 'ignore' })
    execFileSync('git', ['worktree', 'add', '-b', 'wt-branch', worktreeRepo], {
      cwd: mainRepo,
      stdio: 'ignore'
    })

    const idMain = resolveProjectIdentityFromCwd(mainRepo)
    const idWt = resolveProjectIdentityFromCwd(worktreeRepo)
    expect(idMain.isGitRepo).toBe(true)
    expect(idWt.projectKey).toBe(idMain.projectKey)
    expect(idWt.kbId).toBe(idMain.kbId)

    const active = await runMemoryBridgeHook(
      {
        event: 'prompt',
        target: 'codex',
        cwd: worktreeRepo,
        prompt: 'What is our CI rule?',
        env: {},
        homeDir
      },
      backend
    )
    expect(active.deferred).toBe(false)
    expect(active.kbId).toBe(idMain.kbId)
    expect(active.injectedContext).toBe('Shared knowledge hit')
    expect(queryContext).toHaveBeenCalledTimes(1)

    const stopRes = await runMemoryBridgeHook(
      {
        event: 'stop',
        target: 'codex',
        cwd: worktreeRepo,
        messages: [{ role: 'user', content: 'Use pnpm check:changed' }],
        env: {},
        homeDir
      },
      backend
    )
    expect(stopRes.retained).toBe(true)
    expect(retainTurn).toHaveBeenCalledTimes(1)

    // Non-git folder fallback still yields a valid projectKey
    const plainDir = join(rootDir, 'plain-folder')
    mkdirSync(plainDir, { recursive: true })
    expect(existsSync(plainDir)).toBe(true)
    const plainId = resolveProjectIdentityFromCwd(plainDir)
    expect(plainId.isGitRepo).toBe(false)
    expect(plainId.projectKey).toContain('plain-folder-')
  })
})
