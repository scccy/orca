const MEMORY_TARGETS_FLAG_HELP =
  '--targets <list>       Comma-separated CLI targets: dsh,claude,codex,agy,cursor'
const MEMORY_HOME_DIR_FLAG_HELP =
  '--home-dir <path>      Override user home directory for bridge config and target files'
const MEMORY_DSH_HOME_FLAG_HELP =
  '--dsh-home <path>      Override dsh home directory (default $DSH_HOME or ~/.dsh)'

export const MEMORY_SCOPED_FLAG_HELP: Record<string, Record<string, string>> = {
  'memory install': {
    targets: MEMORY_TARGETS_FLAG_HELP,
    'defer-in-orca':
      '--defer-in-orca        Silently defer CLI memory hooks inside Orca sessions (ORCA_STRUCTURED_SESSION=1)',
    'defer-official-dsh':
      '--defer-official-dsh   Disable conflicting official dsh memory plugins during install',
    provider: '--provider <id>        External memory provider id (default hindsight)',
    endpoint:
      '--endpoint <url>       Memory backend HTTP(S) endpoint URL (default http://127.0.0.1:8888)',
    'home-dir': MEMORY_HOME_DIR_FLAG_HELP,
    'dsh-home': MEMORY_DSH_HOME_FLAG_HELP,
    'bridge-cmd': '--bridge-cmd <cmd>     Override bridge executable prefix written into hooks'
  },
  'memory uninstall': {
    targets: MEMORY_TARGETS_FLAG_HELP,
    'home-dir': MEMORY_HOME_DIR_FLAG_HELP,
    'dsh-home': MEMORY_DSH_HOME_FLAG_HELP
  },
  'memory status': {
    targets: MEMORY_TARGETS_FLAG_HELP,
    'home-dir': MEMORY_HOME_DIR_FLAG_HELP,
    'dsh-home': MEMORY_DSH_HOME_FLAG_HELP
  },
  'memory bridge': {
    target: '--target <cli>         Target CLI identifier: dsh, claude, codex, agy, or cursor',
    hook: '--hook <event>         Lifecycle hook event: session-start, prompt, or stop',
    cwd: '--cwd <path>           Working directory used to derive projectKey and shared KB id',
    prompt: '--prompt <text>        User prompt text to query shared project knowledge for',
    'session-id': '--session-id <id>      External CLI session identifier for stop retain tagging',
    marker: '--marker <id>          Installed hook marker identifier',
    'home-dir': MEMORY_HOME_DIR_FLAG_HELP
  },
  'memory bridge-mcp': {
    target: '--target <cli>         Target CLI identifier: dsh, claude, codex, agy, or cursor',
    marker: '--marker <id>          Installed MCP entry marker identifier'
  }
}
