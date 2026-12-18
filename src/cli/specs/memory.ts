import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

const TARGETS_USAGE = '[--targets <dsh,claude,codex,agy,cursor>]'

export const MEMORY_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['memory', 'install'],
    summary: 'Install Orca external memory hooks and MCP entries into agent CLIs',
    usage:
      `orca memory install ${TARGETS_USAGE} [--defer-in-orca] [--defer-official-dsh] ` +
      '[--provider <id>] [--endpoint <url>] [--home-dir <path>] [--dsh-home <path>] [--bridge-cmd <cmd>] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'targets',
      'defer-in-orca',
      'defer-official-dsh',
      'provider',
      'endpoint',
      'home-dir',
      'dsh-home',
      'bridge-cmd'
    ],
    repeatableFlags: ['targets'],
    booleanFlags: ['defer-in-orca', 'defer-official-dsh'],
    notes: [
      'Idempotently writes managed hook and MCP entries while preserving existing CLI configuration.',
      'With --defer-in-orca (default on), installed CLI hooks silently defer when ORCA_STRUCTURED_SESSION=1.',
      'Runs locally on the machine that executes this command.'
    ],
    examples: [
      'orca memory install --targets dsh,claude --defer-in-orca',
      'orca memory install --targets dsh,claude,codex,agy,cursor --json'
    ]
  },
  {
    path: ['memory', 'uninstall'],
    summary: 'Remove Orca external memory bridge entries from agent CLIs',
    usage: `orca memory uninstall ${TARGETS_USAGE} [--home-dir <path>] [--dsh-home <path>] [--json]`,
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'targets', 'home-dir', 'dsh-home'],
    repeatableFlags: ['targets'],
    notes: [
      'Removes only Orca managed hook/MCP blocks and restores any deferred official dsh plugin entries.',
      'Runs locally on the machine that executes this command.'
    ],
    examples: ['orca memory uninstall --targets dsh,claude', 'orca memory uninstall --json']
  },
  {
    path: ['memory', 'status'],
    summary: 'Show external memory bridge installation status and detected conflicts',
    usage: `orca memory status ${TARGETS_USAGE} [--home-dir <path>] [--dsh-home <path>] [--json]`,
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'targets', 'home-dir', 'dsh-home'],
    repeatableFlags: ['targets'],
    notes: [
      'Reports the saved bridge configuration, target detection/install status, and dsh conflicts.'
    ],
    examples: ['orca memory status', 'orca memory status --targets dsh,claude --json']
  },
  {
    path: ['memory', 'bridge'],
    summary: 'Execute an installed CLI memory bridge lifecycle hook',
    usage:
      'orca memory bridge --target <dsh|claude|codex|agy|cursor> --hook <session-start|prompt|stop> ' +
      '[--cwd <path>] [--prompt <text>] [--session-id <id>] [--marker <id>] [--home-dir <path>] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'target',
      'hook',
      'cwd',
      'prompt',
      'session-id',
      'marker',
      'home-dir'
    ],
    // Installed CLI hook scripts invoke this entrypoint; users run install/status/uninstall.
    hidden: true,
    notes: [
      'Silently defers with exit code 0 when ORCA_STRUCTURED_SESSION=1 and deferInOrca is active.'
    ]
  },
  {
    path: ['memory', 'bridge-mcp'],
    summary: 'Serve the Orca external memory stdio MCP bridge for installed CLIs',
    usage: 'orca memory bridge-mcp --target <dsh|claude|codex|agy|cursor> [--marker <id>] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'target', 'marker'],
    hidden: true
  },
  {
    path: ['memory', 'project'],
    summary: 'Manage project knowledge for an authorized PRBot from its own chat',
    usage:
      'orca memory project <list-kbs|create-kb|list|get|create|update|delete|delete-kb|bind|unbind> --provider <id> ' +
      '[--kb <id>] [--document <id>] [--title <text>] [--content <text>] [--path <path>] ' +
      '[--query <text>] [--permission <ro|rw>] [--bot <id>] [--json]',
    allowedFlags: [
      ...LOCAL_COMMAND_FLAGS,
      'action',
      'provider',
      'kb',
      'document',
      'title',
      'content',
      'path',
      'query',
      'permission',
      'bot'
    ],
    positionalArgs: ['action'],
    notes: [
      'Requires a PRBot own-chat session; the host verifies the requesting PRBot and its authorized project.',
      'Runs locally on the machine that executes this command.'
    ],
    examples: [
      'orca memory project create-kb --provider fake-mem --json',
      'orca memory project list-kbs --provider fake-mem --json',
      'orca memory project list --provider fake-mem --json',
      'orca memory project create --provider fake-mem --title Runbook --content "Steps"',
      'orca memory project bind --provider fake-mem --permission ro',
      'orca memory project bind --provider fake-mem --bot bot-b --permission ro'
    ]
  },
  {
    path: ['memory', 'dispatch'],
    summary: 'Resolve memory tools for a dispatch from its main Bot chat or by a human verifier',
    usage: 'orca memory dispatch --dispatch <id> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'dispatch'],
    notes: [
      'The host resolves the target dispatch record, the caller and the current permissions; the client only names the dispatch.',
      'Run from the dispatch main Bot own chat, or from an authenticated human caller with current access to the original dispatch.',
      'Runs locally on the machine that executes this command.'
    ],
    examples: ['orca memory dispatch --dispatch dispatch-a --json']
  }
]
