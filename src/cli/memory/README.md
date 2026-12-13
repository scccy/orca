# Orca Multi-CLI Memory Bridge (`src/cli/memory`)

CLI bridge installer and runtime deferral layer for `dsh`, `claude`, `codex`, `agy`, and `cursor`.

## Key Behaviors

- **Auto-defer inside Orca**: When `ORCA_STRUCTURED_SESSION === '1'` (and `deferInOrca: true`), `runMemoryBridgeHook` yields immediately as a silent no-op so Orca Main owns all injection and retain writes without double-writing.
- **Standalone HTTP backend**: The built-in terminal adapter implements the Hindsight API only. Other providers run through Orca-managed sessions; the standalone adapter will not send prompts or messages for an unsupported provider.
- **Standalone terminal activation**: Outside Orca, `resolveProjectIdentityFromCwd` derives a stable `projectKey` from `git rev-parse --git-common-dir` (shared across all git worktrees, with non-git folder fallback) and binds to `kb::proj::<projectKey>`.
- **Idempotent managed config blocks**: Writes marked blocks/entries (`orca-memory-bridge`) so existing user hooks, MCP servers, TOML config, and YAML patches are preserved and uninstall cleanly.
- **`dsh` conflict detection & deferral**: Detects official `@vectorize-io/hindsight-coding-agents` or OpenViking entries in `~/.dsh/cordis.patch.yml`, warns by default, and supports reversible deferral (`deferOfficialDsh: true`).
