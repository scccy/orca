import { MCP_TOKEN_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { type SessionMcpTools, withSessionMcpToolsEnv } from '../session-mcp-tools'

/**
 * What the relay needs in the CLI's env: loopback past any proxy (both spellings, the user's own
 * entries kept), and the token for a CLI that reads it from `ORCA_MCP_TOKEN`.
 */
export function terminalMcpRelayEnv(
  env: Readonly<Record<string, string>>,
  envToDelete: readonly string[],
  tools: SessionMcpTools,
  tokenInEnv: boolean
): Record<string, string> {
  if (!tools.relayed) {
    return {}
  }
  const given = (key: 'NO_PROXY' | 'no_proxy'): Record<string, string> => {
    const value = env[key] ?? (envToDelete.includes(key) ? undefined : process.env[key])
    return value === undefined ? {} : { [key]: value }
  }
  const merged = withSessionMcpToolsEnv({ ...given('NO_PROXY'), ...given('no_proxy') }, tools)
  const referenced = new Set<string>()
  for (const server of tools.servers) {
    if (!('url' in server)) {
      continue
    }
    const authorization = server.headers?.authorization
    const match =
      typeof authorization === 'string'
        ? authorization.match(/^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/)
        : null
    if (match?.[1]) {
      referenced.add(match[1])
    }
  }
  if (tokenInEnv) {
    referenced.add(MCP_TOKEN_ENV)
  }
  const tokens = Object.fromEntries(
    [...referenced].flatMap((name) => {
      const value = tools.env[name]
      return value ? [[name, value] as const] : []
    })
  )
  return {
    NO_PROXY: merged.NO_PROXY!,
    no_proxy: merged.no_proxy!,
    ...tokens
  }
}
