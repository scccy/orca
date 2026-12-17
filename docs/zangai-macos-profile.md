# Zangai macOS profile

The packaged Zangai app uses `~/Library/Application Support/orca-zangai-local-profile` as its default user data root. This separates Electron's single-instance lock, Orca profile state, Bot data, CLI and IPC state, and daemon files from the official Orca installation.

Builds created by `build:mac:zangai` carry `ORCA_ZANGAI_BUILD=1`; this identity is independent of the embedded Electron app name (`orca`). An explicit `--user-data-dir` keeps taking precedence. Do not point both app editions at the same user data directory.
