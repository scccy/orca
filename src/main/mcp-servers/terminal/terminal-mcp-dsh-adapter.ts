import { createHash } from 'node:crypto'
import type { BotToolServer } from '../../../shared/bot-tools'
import { tokenizeStartupCommand } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import {
  launchFileBasename,
  launchTextFilePath,
  NOT_PLAIN,
  skip,
  withArgs,
  type TerminalMcpAdapter
} from './terminal-mcp-delivery'

const dshServerName = (name: string, used: Set<string>): string => {
  const clean = name.replace(/[^A-Za-z0-9_-]/g, '_') || 'server'
  const preferred = `orca_${clean}`
  let candidate =
    preferred.length <= 32
      ? preferred
      : `orca_${clean.slice(0, 19)}_${createHash('sha256').update(name).digest('hex').slice(0, 8)}`
  for (let n = 2; used.has(candidate); n += 1) {
    const suffix = `_${n}`
    candidate = `${candidate.slice(0, 32 - suffix.length)}${suffix}`
  }
  used.add(candidate)
  return candidate
}

const dshBearerExpression = (value: string): string | null => {
  const match = /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value)
  return match ? `!!js '\`Bearer \${process.env.${match[1]}}\`'` : null
}

function dshPatchYaml(servers: readonly BotToolServer[]): string {
  const used = new Set<string>()
  const lines = ['- insert:']
  for (const server of servers) {
    const serverName = dshServerName(server.name, used)
    lines.push(
      `    - id: ${JSON.stringify(`mcp-${serverName}`)}`,
      `      name: '@deepseek-ai/dsh-mcp-client'`,
      `      config:`,
      `        serverName: ${JSON.stringify(serverName)}`
    )
    if ('url' in server) {
      lines.push(`        transport: streamable-http`, `        url: ${JSON.stringify(server.url)}`)
      if (server.headers && Object.keys(server.headers).length > 0) {
        lines.push(`        headers:`)
        for (const [header, value] of Object.entries(server.headers)) {
          const expression = dshBearerExpression(value)
          lines.push(`          ${JSON.stringify(header)}: ${expression ?? JSON.stringify(value)}`)
        }
      }
    } else {
      lines.push(`        transport: stdio`, `        command: ${JSON.stringify(server.command)}`)
      if (server.args.length > 0) {
        lines.push(`        args: ${JSON.stringify(server.args)}`)
      }
      if (server.env && Object.keys(server.env).length > 0) {
        lines.push(`        env: ${JSON.stringify(server.env)}`)
      }
    }
  }
  return `${lines.join('\n')}\n`
}

export const dsh: TerminalMcpAdapter = {
  agent: 'dsh',
  executables: ['dsh-tui', 'dst', 'dsh'],
  wsl: true,
  async deliver(launch, executable) {
    const path = await launchTextFilePath(launch, 'dsh', 'yml', dshPatchYaml(launch.servers))
    if (!path) {
      return skip('its launch config couldn’t be written')
    }
    const parsed = tokenizeStartupCommand(launch.command, launch.shell)
    const index = parsed.ok ? parsed.tokens.indexOf(executable) : -1
    const subcommand =
      parsed.ok && index >= 0 && parsed.tokens[index + 1] === 'tui' && executable.endsWith('dsh')
        ? 'tui'
        : undefined
    const command = withArgs(launch, this.executables, ['--patch', path], subcommand)
    const launchFile = launchFileBasename(path)
    return command
      ? {
          delivered: true,
          command,
          tokenInEnv: launch.servers.some((server) => 'url' in server && server.headers),
          ...(launchFile ? { launchFile } : {})
        }
      : skip(NOT_PLAIN)
  }
}
