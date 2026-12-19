# Writing an Orca plugin

From an empty folder to a plugin anyone can install from a catalog. The field-by-field rules
live in the generated references: [manifest](plugin-manifest.md), [catalog](plugin-catalog.md),
[host API](plugin-host-api.md), [themes](plugin-themes.md) and [theme tokens](plugin-theme-tokens.md),
[syntaxes](plugin-syntax.md). Listed plugins must follow the
[plugin listing policy](plugin-listing-policy.md).

## 1. Write

A plugin is a folder (in practice its own Git repository) with `orca-plugin.json` at the root.
Start from one of these, or scaffold one with `orca plugin create` (see [Validate](#3-validate)).
Add the `$schema` line from `orca-gleam-syntax` to your manifest for editor completion.

| Example                               | Execution        | Shows                                                                                                                     |
| ------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `examples/plugins/orca-gleam-syntax`  | `data`           | A syntax, no code                                                                                                         |
| `examples/plugins/hello-tsx`          | `sandboxed-ui`   | A [components](plugin-declarative-ui.md) TSX panel with no build step                                                     |
| `examples/plugins/hello-worker-panel` | `trusted-worker` | A TSX panel with its own worker, storage atom, settings and events ([Panels, workers and data](#panels-workers-and-data)) |
| `examples/plugins/hello-components`   | `sandboxed-ui`   | The same kind of [components](plugin-declarative-ui.md) panel, bundled first                                              |
| `examples/plugins/hello-orca`         | `trusted-worker` | A panel, a worker command and events                                                                                      |

Leave `publisher` out. Orca names the publisher after where the plugin comes from, the way a
[Go module path](https://go.dev/ref/mod#module-path) is its repository path: the owner of the
repository, lowercased (`acme` for `github.com/Acme/gleam-syntax`), so the plugin installs as
`acme.gleam-syntax`. Nobody can choose a publisher name that is not theirs.

| Installed from                    | Publisher                                                    |
| --------------------------------- | ------------------------------------------------------------ |
| The official or community catalog | the repository owner, set by the catalog in the entry's `id` |
| Another catalog                   | whatever that catalog's entry `id` says                      |
| A Git URL                         | the URL's owner (`.` and `_` become `-`)                     |
| A local or development folder     | `local`                                                      |

`publisher` is deprecated: Orca ignores it for catalog and Git installs. Leaving it out needs
`engines.orca` of at least `>=1.4.246`, because older Orca requires the field and refuses a
value that differs from the catalog's. To keep supporting older Orca, keep `publisher` and set it
to the repository owner; `validate:plugin` warns about it either way. An install made before
1.4.246 keeps its key, approvals and data. A local or development folder that still declares
`publisher` keeps using it until you remove it.

When copying the Gleam example, also drop its `stablyai` publisher and `orca-` id prefix: both are
reserved for Orca's own plugins, as are owners named `official`, `anthropic`, `openai`, `github`
or starting with `orca`.

Pick the lowest `execution` profile that covers what you contribute; it decides what the user is
asked to approve:

- `data`: themes, terminal themes, icon themes, syntaxes, translations. Installs in one click.
- `declarative`: commands that run Orca actions, shortcuts, VM recipes. Reviewed before they
  are enabled.
- `sandboxed-ui`: panels and custom editors, in a sandboxed frame that talks to Orca only
  through `window.orca` (see [Frames](#frames-windoworca)) and can call only the host methods
  whose surfaces list `panel` or `editor`.
  Orca's colors reach frame CSS as `--orca-background`, `--orca-foreground`, `--orca-primary`
  and the rest of its [frame variables](plugin-theme-tokens.md#frame-css-variables), so they never
  collide with a frame's own variables.
- `trusted-worker`: `main` runs in a separate Node process and can call every host method its
  `capabilities` allow. There is no global switch for these full-access plugins: each one runs
  only after the user approves it on install. An enterprise policy to block full-access plugins
  may come later.

Set `engines.orca` to the newest `Since` of any field you use, and `pluginApi` (currently `1`)
only when a panel or worker calls the host API.

### Frames: `window.orca`

Before any plugin code runs, the frame shell defines a frozen `window.orca`. It is the only
supported way to talk to Orca; the messages underneath are internal and change without notice.

```js
orca.api // { major: 1, minor: 2 }: the host API this Orca implements
if (orca.host.has('workspace.readContext')) {
  // Synchronous: is the method offered to this surface by this Orca?
  const controller = new AbortController()
  try {
    const context = await orca.host.call('workspace.readContext', {}, { signal: controller.signal })
  } catch (error) {
    // error.code, error.message, error.retryable, error.retryAfterMs (rate_limited only)
  }
}
const subscription = orca.on('theme', ({ colorScheme }) => {})
subscription.dispose()
```

Two calls need a click or key press in the frame (they reject with `not_permitted` otherwise)
and work only in the desktop app (in browser clients `orca.shell` and `orca.files` are undefined and
`orca.host.has` answers false):

```js
button.onclick = () => orca.shell.openExternal('https://example.com/docs') // http:, https:, mailto:
// Orca asks the person before a web host this plugin was not allowed; { opened: false } if they cancel.
const { status } = await orca.files.saveAs({
  suggestedName: 'chart.png',
  mimeType: 'image/png',
  data: arrayBuffer
})
// status is 'saved' or 'cancelled' (the person closed the dialog). The plugin never learns the
// path, and the file is marked as downloaded so the OS warns before opening it. Any mimeType is
// accepted; the dialog filters by the suggested name's extension. Executable, script, installer,
// shortcut and disk-image types (.exe, .js, .sh, .app, .lnk, .iso…) are refused.
```

`orca.locale` is Orca's UI language as a BCP-47 tag (`navigator.language` follows the
operating system, not Orca). `<input type="file">` opens the system file picker.

Methods, their surfaces and their errors are in the [host API reference](plugin-host-api.md).
Aborting the `signal` rejects the call with `cancelled`. Treat an error `code` you do not know as
`action_failed`. Params are strict: a field the running Orca does not know is refused with
`invalid_params`, so check `orca.host.has` or `orca.api.minor` before using a newer one.

#### When a panel is hidden

An html panel's page closes when another sidebar tab is picked or the sidebar is closed, and loads
again when the panel is shown, so keep anything that must outlast it in storage or the worker. To
keep the page running instead (a long form, a view that is slow to rebuild), set
`"whenHidden": "keep"` on the panel (needs `engines.orca` `>=1.4.291`; older releases refuse the
manifest, and a strict manifest has no fallback). A `components` panel ignores `"keep"`, with a
warning. It is a hint, not a promise: Orca keeps only a few hidden pages and still closes one to make
room for another, after it stays hidden for a long time, or when the plugin changes, is disabled or
its page crashes.

A closed page gets no notice, so save as you go. Do not rely on `document.visibilityState`,
`visibilitychange` or slowed timers to learn that your panel is hidden: a kept page may see none of
them and keep running at full speed. Keep its polling, animation and other background work light. It
also holds its memory the whole time it is hidden.

#### Files and assets

In the desktop app each plugin's frames run in their own isolated process, storage and origin,
`orca-plugin-frame://<key>/`, served from your plugin folder. Load scripts, styles, images, fonts,
WASM and workers by relative URL (`<script src="lib/app.js">`, `new Worker('worker.js')`,
`WebAssembly.instantiateStreaming(fetch('lib/mod.wasm'))`), and `localStorage` and IndexedDB
persist per plugin. The network is closed: anything not in your plugin folder, `data:` or
`blob:` fails to load, whatever your own CSP says, and the frame makes no connections, requests or
DNS lookups of its own. Links to other pages in your folder navigate the frame; for anything else
use `orca.shell.openExternal`, which needs a click and, for a web host your plugin has not opened
before, the person's OK in an Orca prompt that shows the URL (they can always allow that host). A file that is a custom editor's
`entry` gets the editor API; every other HTML page gets the panel API.

With isolated frames, scripts may be TypeScript or JSX with no build step: `<script type="module"
src="app.tsx">` loads `app.tsx` transpiled, with its relative imports resolved, as described in
[No build step](plugin-declarative-ui.md#no-build-step). A panel or custom editor `entry` may itself
be a `.ts` or `.tsx` module (needs `engines.orca` `>=1.4.246`); Orca then serves a page that loads
it, with an empty `<div id="root">`. Only components panels get JSX for `orca`; a frame that
uses JSX must bring its own runtime as relative files.

Browser clients (`orca serve` in a web browser) still load a frame as one sandboxed document
with an opaque origin and `connect-src 'none'`: inline your scripts and styles, use `data:` URLs
for images and fonts, and do not rely on storage, workers or WASM loaded by URL there.

A worker's `main` module's **default export** is `activate(orca)`, which Orca calls once when the
worker starts; it may be `async`. A named `export function activate` is not called: the worker
fails to start with an error saying so.
An optional `export function deactivate()` runs (and is awaited, for up to 2 seconds) before the
worker stops, for flushing state. If Orca's main process crashes or is force-quit, every pending
or new `orca` call rejects with code `unavailable`, and `deactivate` still runs within the same
2 seconds (but not if this happens while `activate` is still running). Catch those rejections: an
unhandled one, even in background code, ends the worker before `deactivate` finishes. The worker
may also stop when it has been idle for a while, and starts again on its next command, event or
panel request.

```ts
import type { OrcaWorkerApi } from 'orca/worker'

export default async function activate(orca: OrcaWorkerApi) {
  orca.commands.register('hello', () => 'Hello from the worker')
}

export async function deactivate() {}
```

Workers get the same calls on the `orca` object passed to `activate(orca)`:
`orca.api`, `orca.host.call(method, params, { signal })`, `orca.host.has(method)`, plus
`orca.commands.register(id, (args, { signal }) => …)` and `orca.events.on(event, handler)`, which
both return `{ dispose() }`, and the panel and data APIs in
[Panels, workers and data](#panels-workers-and-data). A command's `signal` aborts when Orca stops waiting for it.
`orca.log(message)` writes to `orca plugin logs`. `orca.grantedCapabilities` is the frozen list of
capability kinds the user approved (such as `['storage:own']`), fixed when the worker starts; the
host still checks each call. In `agent.status.changed`, `state` and `mainAgent.state` are one of `working`, `blocked`, `waiting`
and `done`. Every event's payload is in the [host API reference](plugin-host-api.md#events).

A worker command can take over one of Orca's own actions with `"replaces": "<action>"` in
`contributes.commands` (the same actions a declarative `action` may name; `engines.orca`
`>=1.4.248`). When that action fires from its shortcut, the palette or a menu, Orca runs the
command instead; if the worker fails or has not answered within 2 seconds, Orca runs its own. To
wrap Orca's own, the command calls `orca.host.call('commands.run', { action })`, which always
runs the built-in, never a replacement. The
person sees each replacement before approving the plugin and can switch it back on the plugin's
page. When two plugins replace the same action, the one installed first does, and the other's log
says so.

To test a handler without reproducing the real trigger, fire the event at a development plugin:

```sh
orca plugin dev emit . workspace.created --data '{"workspaceId":"wt-1","kind":"worktree","path":"/repo","branch":"main"}'
```

It follows the normal rules: the plugin must be approved and granted the event's capability, and
`--data` is checked against the event's payload schema. The worker hears it when it lists the
event in `contributes.events` (it starts if it is not running), and each of the plugin's open
panels hears it once it has subscribed with `orca.on(event, …)`; with neither, it is refused.
Installed plugins are refused. `--json` prints `{ pluginKey, event, delivered: { worker, panels } }`.
A handler's errors land in `orca plugin logs` and `orca plugin dev watch`.

To call a worker's `orca.panels.handle(name, …)` handler without opening its panel, use
`orca plugin dev request . <name> --data '<json>'`. It goes through the same path as a panel's
`plugin.request` (approved development plugin with `main`; the worker starts if needed) and
prints `{ pluginKey, name, result }`. A handler failure exits `1` with `plugin_request_failed` and
the worker's code (`unknown_method`, `timeout`, ...) in `error.data.requestCode`.

A worker's `main` is an ES module: `.js`/`.mjs`, or `.ts`/`.mts` with no build step (needs
`engines.orca` `>=1.4.246`). Orca transpiles TypeScript files in your plugin folder as Node loads
them, keeping line numbers, so stack traces point at your `.ts` lines; enums and parameter
properties work too. JSX does not (no `.tsx` worker files). Relative imports resolve as in frames:
`./util`, `./util.js` and `./util.ts` all find `util.ts`, and `./store` finds `store/index.ts`.
Everything else, such as `node:` builtins, resolves exactly as Node resolves it for a JavaScript
worker. `orca/worker` holds only types, so import it with `import type`; a value import fails when
the worker starts.

A worker does not inherit Orca's full environment: tokens, shell-rc variables and display variables
(`DISPLAY`, `WAYLAND_DISPLAY`) are withheld. It keeps `PATH`, `HOME`, the login name (`USER`,
`LOGNAME`, `USERNAME`), locale and temp-dir variables, plus `XDG_RUNTIME_DIR`,
`DBUS_SESSION_BUS_ADDRESS` and `SSH_AUTH_SOCK` from Orca's launch
environment, so `git` credential helpers (such as libsecret) and ssh-agent can reach the session
Orca started in. `ORCA_USER_DATA_PATH` names the profile Orca runs from, and on Windows the
worker also keeps `APPDATA` and `LOCALAPPDATA`, so the `orca` CLI reaches the running app. `GIT_TERMINAL_PROMPT=0` is set, so `git` fails instead of asking
for a password. TLS trust settings (`NODE_EXTRA_CA_CERTS`, `NODE_USE_SYSTEM_CA`, `SSL_CERT_FILE`,
`SSL_CERT_DIR`, `GIT_SSL_CAINFO`, `GIT_SSL_CAPATH`, `CURL_CA_BUNDLE`, `REQUESTS_CA_BUNDLE`) pass
through when Orca's launch environment sets them.
This filter only keeps secrets held in Orca's environment out of plugins; it is not a sandbox. A
worker runs as you and can read your files, saved logins and SSH keys like any other program.

The worker always runs on the desktop machine, even when the agent does not: a workspace on an SSH
host or a `runtime:<environment>` host (a WSL distro, a paired machine), a workspace whose path is
inside WSL, or a project on a Windows drive whose runtime is set to WSL. An agent there cannot run
scripts by their desktop paths or reach a socket the worker opens. Before an `agent.launch.before`
hook adds such paths to a command, look the workspace up in `workspace.list` and leave the launch
unchanged unless `hostId` is `local` or null (this machine) and `path` does not start with
`\\wsl.localhost\`, `\\wsl$\` or `//wsl.localhost/` (compared case-insensitively). Also leave it
unchanged when `workspaceId` is null or the lookup finds no workspace. A Windows-drive project
running in WSL still reports `local` with a `C:\` path, so a hook cannot tell it apart yet.

### Panels, workers and data

A plugin's panels, custom editors and worker are one program. A panel asks its own worker, the
worker pushes back, and both read the same storage, settings and secrets (with the same
capabilities). Every surface spells it the same way: frames on `window.orca`, components panels
as imports from `orca`, workers on the `orca` from `activate`.

Declare the contract once, in a file both sides include, and both type-check against it:

```ts
// src/protocol.ts
export {}
declare module 'orca' {
  interface PluginRequests {
    'todos.list': { input: { done?: boolean }; output: Todo[] }
  }
  interface PluginPanelEvents {
    'todos.changed': { count: number }
  }
}
```

The worker answers and posts:

```js
export default function activate(orca) {
  orca.panels.handle('todos.list', async ({ done }, { panel, signal }) => list(done))
  // To every open panel of this plugin, or one: { panel: id } from a request's context.
  orca.panels.post('todos.changed', { count: 3 })
}
```

A panel asks and listens (in a frame, the same methods are on `orca.plugin`):

```ts
import { plugin } from 'orca'
const todos = await plugin.request('todos.list', { done: false }, { timeoutMs: 5000 })
plugin.on('todos.changed', ({ count }) => {})
```

- `plugin.request` starts the worker if it is not running, so a panel-only plugin can keep its
  logic in a worker that runs only while someone uses it. It needs `main` (`trusted-worker`).
- It rejects with `unknown_method` when no handler has that name, `timeout` past `timeoutMs`
  (default 30 s, at most 120 s; the handler's `signal` aborts then, and when the panel closes),
  `unavailable` when the worker cannot start, or the `code` the handler threw (`invalid_params`,
  `conflict` and the other host error codes; anything else is `action_failed`).
- Inputs and answers are JSON: an input up to 64 KiB, an answer up to 1 MiB. Posts are fire and
  forget, up to 256 KiB each and 200 per 10 seconds per plugin.
- Only the same plugin's panels and worker can reach each other.

Storage, settings and secrets are the plugin's own, shared by every surface:

```ts
import { atom, storage, settings, secrets } from 'orca'
await storage.set('filters', { done: false }) // storage:own
storage.onDidChange(({ key }) => {}) // any surface's write, the person's included
const url = await settings.get('apiUrl') // settings:own; declared ones read as their default
await secrets.set('token', value) // secrets:own
// A components atom kept in storage: the worker reads storage.get('todos') and its writes
// update the atom.
const todos = atom('todos', [], { persist: 'storage' })
```

Declare settings the person edits in `contributes.settings`; Orca shows them under the plugin in
its Settings and checks every value against the declaration:

```json
"settings": [
  { "key": "apiUrl", "title": "Server URL", "type": "string", "default": "https://example.com" },
  { "key": "pageSize", "title": "Page size", "type": "integer", "default": 20, "minimum": 1 }
],
"capabilities": [{ "kind": "settings:own" }]
```

`type` is `string`, `number`, `integer` or `boolean`; `enum` (with `enumLabels`), `minimum`,
`maximum`, `maxLength`, `multiline` and `placeholder` shape the control. A setting needs the
`settings:own` capability, which is also how code reads it.

Panels hear workspace and agent events the same way workers do, with the same capability:
`on('agent.status.changed', handler)` needs `agent:read`, the workspace events `workspace:read`.
A panel needs no `contributes.events` entry for that; it subscribes while it is open.

To show the workspace's agents, list them once with `agents.list` (`agent:read`), then follow
`agent.status.changed`. Both name each agent's terminal with `terminalId`, the id
`workspace.readContext` lists (with each terminal's `title`) and `terminal.sendText` takes; an
event's `paneKey` is Orca's own pane id. `workspace.changed` (`workspace:read`) carries the new
`workspace.readContext` answer whenever focus moves to another workspace or its terminals open,
close or are renamed, and once right when a panel or worker subscribes, so a panel never polls
and never starts out stale.

```ts
import { atom, host, on, read, set, update } from 'orca'
const agents = atom<{ terminalId: string | null; title: string | null; state: string }[]>([])
export async function setup() {
  set(agents, (await host.call('agents.list')).agents)
  on('agent.status.changed', ({ terminalId, title, state }) =>
    update(agents, (list) => [
      { terminalId: terminalId ?? null, title: title ?? null, state },
      ...list.filter((agent) => agent.terminalId !== terminalId)
    ])
  )
  on('workspace.changed', async () => set(agents, (await host.call('agents.list')).agents))
}
```

### Custom editors

A custom editor opens files that end in one of its `extensions` (with the dot, such as
`.excalidraw`) or carry one of its exact `filenames` in the editor tab, beside Source. Syntaxes
match files the same way. It runs in the same sandboxed frame as a panel (no Node, no file system), and Orca keeps
the buffer, dirty state, saving, the external-change banner, read-only tabs and remote (SSH or
paired host) files; the frame only gets the document, never a path. Editor and panel plugins are
trusted code, and an editor can read every file it opens, so install ones you trust.

Set `"frame": "isolated"` (needs `engines.orca` `>=1.4.248`) for an editor that needs the
desktop app's isolated frame, such as one that loads a large library. Browser clients, and the
desktop app with isolated frames switched off, then never run it in the fallback frame: the file
opens in Source with "This editor needs the Orca desktop app". The default, `any`, runs wherever
the client can.

An editor's `window.orca` adds `document`. Most editors need only `session()`, which does the
document sync for you:

```js
const doc = await orca.document.session({
  decode: (content) => parseScene(content.text), // default: the text itself
  encode: (scene) => ({ kind: 'text', text: serializeScene(scene) }), // default: plain text
  merge: (base, outside, mine) => mergeScenes(base, outside, mine), // optional
  debounceMs: 250 // optional, the default
})
render(doc.value) // the latest value, including changes Orca has not accepted yet
doc.onReplace((scene) => render(scene)) // the file changed outside, or a conflict merged
onUserEdit((scene) => doc.change(scene)) // a no-op while doc.readOnly
await doc.flush() // send now; rejects with the refusal's code
```

`session()` resolves once Orca has sent the theme, locale and first document, so start the editor
from it. It keeps one edit in flight and coalesces later changes, moves its baseline only when Orca
accepts an edit, and never hands your own accepted edits back through `onReplace`. A refused edit
keeps your draft and rejects `flush()`. On `conflict` it calls `merge(base, outside, mine)` once,
where `base` is the last accepted value, and sends the result. Without `merge` the outside
document wins, since an agent may have written the file: the draft is dropped, `onReplace` gets
the outside value, and `flush()` rejects with `conflict`. Pass `merge` to keep both sides. With
`merge`, a write to the file on disk while the tab has unsaved edits also reaches the editor:
Orca calls `merge(base, outside, mine)` with `base` the disk content those edits started from,
the tab keeps the merged result unsaved, and its Reload/Overwrite banner is not shown. This
applies to a local file open in one editor view; elsewhere, without `merge`, or when the editor
does not answer within a second, that banner decides. It answers Orca's `editor.flush`
itself before a save. Bytes editors pass both `decode` and `encode`. Check `'session' in
orca.document` to support older Orca.

Orca keeps no undo history for a custom editor: Cmd/Ctrl+Z reaches the frame, and the editor owns
undo.

The lower-level calls, for an editor that does its own sync:

```js
const doc = await orca.document.get() // { version, readOnly, content, fileType? }
// The current document right away, then each one Orca sends when the file changes outside the editor.
orca.document.onDidChange((doc) => render(doc))
await orca.document.applyEdit({ baseVersion: doc.version, content: { kind: 'text', text } })
orca.on('editor.flush', () => sendPendingEdit()) // before a save; Orca waits for the promise
```

`content` is `{ kind: 'text', text }` for a text editor (the default `contentKind`). An edit is
the full new content, made against document `baseVersion`; send one only when the user changes
the document, never on load. `applyEdit` rejects with `conflict` when the file changed outside
the editor since that version (edit the newer document instead), `too_large` past the size cap,
and `not_permitted` when `readOnly` is true (an agent transcript, say). `version` rises with each
document Orca sends, not with your own edits.

Set `"contentKind": "bytes"` for a binary format such as a spreadsheet. Orca reads the file
itself (locally, over SSH or from a paired host) and the document's `content` is
`{ kind: 'bytes', bytes }`, where `bytes` is an `ArrayBuffer`, plus the matched suffix as
`fileType`. An edit is the whole new file the same way: `content: { kind: 'bytes', bytes }`.
Orca marks the tab dirty and saves the bytes with the tab's normal save, replacing the file
atomically; a save is refused if the file changed on disk since the document's version, and the
banner offers Reload or Overwrite. Saving to a remote host needs an Orca server new enough to
replace binary files. Source shows the binary placeholder, unsaved bytes are not kept across
restarts, and bytes tabs don't autosave.

Documents and edits are capped at 64 MiB, text or bytes, on every route (local, SSH and paired
hosts): a larger file shows "too large to open", and a larger edit is rejected with `too_large`.
Past 16 MiB the tab notes that the file may take a moment. Orca saves on its own save shortcut pressed
inside the frame, never on a call alone.

Theme changes do not reload the frame: the shell updates the `--orca-*` variables and the
`light`/`dark` class on `<html>` in place and emits `theme`. Restyle from the variables, or
listen with `orca.on('theme', …)`, to follow it.

`orca plugin check` (and `dev watch --check`) checks each custom editor without running it or
Orca: from the `entry` it follows local `<script src>` files, inline module scripts and relative
imports, and fails at `file:line:column` on a syntax error (`editor_syntax`), a missing file
(`editor_missing_file`), an import Orca refuses (`editor_import`) and a file over its limit
(`editor_too_large`). String `eval` or `Function`, which the frame refuses, is a warning
(`editor_eval`): the scan can misread rare code. `--json` lists them under `editors`.

To test an editor's sync logic in Node, `mockEditorHost` from `orca/testing` installs
`globalThis.orca` with the real document API and `session()` over an in-memory file:

```ts
import { assert, mockEditorHost, test } from 'orca/testing'

test('keeps an agent write', async () => {
  const host = mockEditorHost({ text: '{"elements":[]}' }) // or { bytes }, plus { readOnly, colorScheme }
  await import('./sync.ts') // your code calls orca.document.session()
  host.replace('{"elements":[1]}') // an outside change
  host.conflictNext() // the next edit is refused with `conflict`
  await host.flush() // as a save does
  assert.equal(host.edits.length, 1) // every applyEdit, refused ones with `refused: code`
  host.setTheme('light')
  host.dispose()
})
```

### MCP servers

`contributes.mcpServers` gives the agents Orca launches on a host your MCP servers, next to the
ones the user added themselves. Each one has a `name` and either a `url` (a remote server) or a
`command` with optional `args` and `env` (a local stdio server):

```json
"execution": "declarative",
"contributes": {
  "mcpServers": [
    { "name": "acme", "url": "https://mcp.acme.dev/mcp" },
    { "name": "acme-local", "command": "npx", "args": ["-y", "@acme/mcp-server"] }
  ]
}
```

- They appear in Settings → MCP servers under **From plugins**, on each host where the plugin is
  installed and enabled. The user picks the agents and workspaces each one is on for; the address
  and command stay yours.
- A server that asks for a sign-in gets Orca's own sign-in, which every agent then uses. Don't put
  keys or tokens in the manifest: it is public, and `headers` aren't accepted.
- The servers are bound to the reviewed manifest, so changing one asks the user to approve the
  update again. Disabling or uninstalling the plugin removes them and signs them out.
- When a name is already taken on that host, Orca gives yours a free one (`acme-2`).

## 2. Load it while you work

From the plugin folder, run:

```sh
orca plugin dev watch .
```

It writes the TypeScript typings (`.orca/types`), loads the folder into Orca as a development
plugin, and stays running: it prints every line your panels, editors and worker log (console
errors arrive as `[frame] <file>:<line> <message>`, at the line in your source file), a
`↻ reloaded` line each time a save reloads the plugin, and status changes such as `errored` or
`invalid` with the error. If an edit asks for new access, it prints the
`orca plugin dev reload <dir> --approve <fingerprint>` command to run from another terminal.
Ctrl-C unloads the folder (unless it was loaded before you started) and exits; press it again
to exit at once. With `--json` it prints one JSON object per line, with a `type` of `loaded`,
`log`, `reloaded`, `status`, `approval`, `check`, `shot`, `shot_skipped`, `warning`, `disconnected` or
`unloaded`, for coding agents. `--check` also runs `orca plugin check` after the load and after each reload and
prints what each components panel drew or threw, with `file:line:col`; it reports a failure while
Orca does not run the plugin (pending approval, errored, invalid), even when the panels render
(`ok` false, `checkOk` true, and `pluginStatus`). Like `orca plugin check`,
it runs your code on this machine outside Orca's sandbox, and it needs a local folder. When the first load needs approval and you run it in a terminal, it prints what the plugin
would be granted (execution, each capability, what it adds) and asks `Approve and load? [y/N]`;
`y` loads it with that approval and keeps watching. Any other answer, Ctrl-C, `--json`, or
output that is not a terminal (a coding agent, a pipe) fails like `orca plugin dev load`: it
exits with code 3 and prints the command to re-run with `--approve` (with `--json`, as one line).
It never approves on its own. The re-run owns the folder the refused attempt added, so its
Ctrl-C unloads it.

### See the panel

`orca plugin shot <plugin-key>` saves a PNG of a panel exactly as Orca draws it, cropped to the
panel, to `.orca/shots/<plugin-key>-<panel>.png` (or `--out <file>`): in the plugin folder when
you run it inside one (the nearest `orca-plugin.json`, up to the repository root), else in the
current folder. It opens the panel in the
right sidebar, waits until the current code has drawn (a components panel's first tree, an HTML
panel's page loaded; up to 15 seconds) and, for a components panel, until its host calls such as
`plugin.request` have answered and redrawn (at most 3 seconds more), and captures it even while Orca's window is hidden or
behind others, without showing, raising or focusing it. `--width <px>` sizes the panel for that
capture only. `--theme light|dark` paints Orca in that mode for that capture only, and only while
its window is hidden or minimized: with the window on screen, the shot keeps the current theme
rather than repaint the app in front of you, and says so (`themeApplied: false` and a
`themeReason`). Your width and theme setting are always put back. `--json` prints `{ path, width,
height, theme, themeApplied, themeReason?, settled, errors, pendingRequests?, actions?,
restored? }`, where `errors` holds the error banner the panel shows and the errors it logged
during the capture, and `pendingRequests` counts host calls still unanswered (above 0, the image
may show the panel still loading). A coding agent reads the
image to see what it built.

`--act '<json>'` drives a components panel before the capture, with the test kit's verbs: a list
(at most 20) such as `[{"type":{"label":"New task"},"text":"Ship","submit":true},
{"press":{"text":"Add"}},{"select":{"label":"View"},"value":"done"},{"toggle":{"label":"Hide
done"}}]`, whose queries match like the kit's (`text`, `label`, `testId`, `type`, `role`). The
kit's Slider, Table and Tree verbs work too: `{"slide":Q,"value":7}`, `{"sort":Q,"column":"name"}`,
`{"selectRows":Q,"keys":["a"]}`, `{"activateRow":Q,"key":"a"}`, `{"loadMore":Q}`, and
`expand`, `collapse`, `selectItem`, `activateItem` with a `key`. Each act goes through Orca's own
control, as your typing or click would, and waits for the panel to redraw and its host calls to
answer. `actions` in the result has one `{ ok, error? }` per act; the first failure skips the
rest, the PNG shows the panel at that point, and the command exits 1. Once captured, Orca puts
the panel's atoms back, persisted ones included, so later shots and you see the panel as it was
(`restored: true`; false when it reloaded during the acts). What handlers did outside the panel
is not rolled back: a press whose handler sends `plugin.request('counter.add')` leaves the
worker's storage changed. It acts only on that
plugin's panel and only while Orca's window is hidden or minimized, so it never clicks under you;
html panels refuse it. An act is not a person's press: a Link's href stays unopened and calls
that need a gesture (`shell.openExternal`, `files.saveAs`) are refused.

`orca plugin shot <dir> --scenario <name>` shoots the panel in one scenario of its
`<entry>.check.ts` (see check fixtures) instead of the live panel. The CLI renders that scenario
the way `orca plugin check` does, with the panel and its worker against a stand-in host, so the
scenario's data never reaches the plugin's real panel, storage, settings or worker. Orca then
draws the resulting tree in a preview of its own, apart from the plugin, and captures it; the
right sidebar is not opened or switched. Like `orca plugin check`, it runs the plugin's code on
your machine without Orca's sandbox, so use it only on code you trust. Pass the plugin folder,
or a development plugin's key when you run it inside that folder; installed plugins are refused.
The result adds `replay: true` and `scenario`, `errors` lists what the render reported, and an
unknown name fails and lists the panel's scenarios. A replay is a still frame: controls whose
value Orca owns start from the tree's props, images show their placeholder, it takes no `--act`,
it works only on this machine (no `--environment`), and it needs Orca's window hidden or
minimized because the preview is drawn inside it. It writes
`.orca/shots/<plugin-key>-<panel>.<scenario>.png` in the plugin folder unless you pass `--out`.

### See a custom editor

`orca plugin shot <dir|plugin-key> --editor <file>` saves a PNG of the plugin's custom editor
showing that file. It opens the file as `orca plugin open --editor` does: in the workspace that
holds it (its real path counts, so `/tmp/a.sketch` matches a workspace at `/private/tmp`), or else
it opens the file's folder as a folder workspace. It loads the editor afresh, waits until the
editor has its document and has asked for it (`orca.document.get` or `orca.document.onDidChange`)
and has painted, then captures exactly the editor, hidden window included. `--width` and
`--height` size the editor for that capture only, and `--theme` works as for panels; both are put
back afterwards. `--act '<json>'` sends real input to the editor first, in its own CSS pixels
from its top-left: `[{"click":[200,150]},{"drag":[[200,150],[400,300]]},{"key":"r"}]` (a `key`
takes a name such as `Enter` and optional `"modifiers":["shift"|"control"|"alt"|"meta"]`), each
painted before the next, and only while Orca's window is hidden or minimized. A shot never
changes your file: with `--act` it copies the file into a temporary folder, shoots the copy in a
temporary folder workspace and removes both afterwards (`copy: true` in the result); pass
`--in-place` to act on the file itself, where edits reach its buffer like your own typing and its
tab stays open with them. Before each `key`, Orca moves focus into the editor (what was focused,
or what the last click or drag hit), so a canvas that keeps focus to itself still gets the key.
Without `--act` it opens the file itself, leaves its buffer alone, and closes the tab if the shot
opened it.
The PNG is always written (`.orca/shots/<plugin-key>-<editor>.png` unless `--out`), but the
command exits 1 and prints `errors` when the editor threw, was blocked by its content policy, or
never asked for its document within 5 seconds. `--json` prints `{ path, editorId, filePath, width,
height, theme, themeApplied, settled, subscribed, errors, acted?, copy? }`. Afterwards Orca shows
the workspace it showed before.

### See what your plugin adds to Orca's chrome

`orca plugin shot <dir|plugin-key> --status-bar` saves a PNG of Orca's status bar, where your
status bar items draw; `--window` saves the whole window. Both capture the hidden window like a
panel shot, without showing or focusing it, and take `--theme` (put back afterwards) and `--out`.
They write `.orca/shots/<plugin-key>-status-bar.png` or `-window.png`. On Linux an html panel's
guest can come out blank in a `--window` shot; shoot the panel itself for it.

When no workspace is showing, a panel shot selects one of this machine's workspaces in the hidden
window first; it fails only when Orca has none.

`orca plugin dev watch . --shot ./.orca/shots` opens one panel (the first, or
`--shot-panel <id>`) in the right sidebar once, then after the load and after each reload that
leaves the plugin running saves a fresh `<plugin-key>-<panel>.png` of it; with `--check`, the
check runs first. It never switches the sidebar again: while you show another tab or close the
sidebar it skips the shot and says so once (`shot_skipped`), and resumes when the panel is back.

`orca plugin open <plugin-key> [--panel <id>]` shows a panel to you in the right sidebar, and
`--editor <file>` opens a file in the plugin's custom editor. It never brings the window forward.

Both need the Orca desktop app with a workspace showing; `orca serve` has no window and refuses
them. A shot never changes the view, so while Orca shows Settings or another full page it fails
with `no_workspace`. With `--environment`, the PNG (at most 5 MiB) comes back to the machine
that ran the command.

To keep a folder loaded without a terminal, use Settings instead:

1. Settings → Plugins: click **Turn on plugins**.
2. **Development folders…** → add the plugin folder. It loads as `local.<id>` (or under its
   deprecated `publisher` while it still declares one), and overrides an installed copy with
   the same key.
3. Review and enable it. Nothing runs before that.

From a terminal (or a coding agent), `orca plugin dev load <dir>` does the same. A content-only
plugin loads at once; anything that runs code fails with `approval_required`, which lists what it
would be granted and the command to re-run with `--approve <fingerprint>`. `orca plugin logs
<publisher.id>` prints its logs and `orca plugin dev unload <dir>` removes it.
`orca plugin install <owner/repo[@ref]>` installs a published plugin the same way, with the Orca
host's own Git credentials for private repositories, and `orca plugin update` keeps it current.

Orca watches development folders and reloads the plugin when its manifest or files change.
Theme, syntax and translation edits show up as you save. Panels and workers are not bound to
their files in development, so saving does not ask for approval again; adding a capability or
moving to a higher execution profile does. Shortcuts and recipes are tied to their files, so
each change to them is reviewed again. **Restart** on the plugin row restarts a worker by hand,
and the plugin's logs show what it printed. `orca plugin dev reload [<dir>]` reloads
now, for a change the watcher missed (network or WSL folders) or after changing commands or
shortcuts, which need a new approval (`--approve <fingerprint>`).

A components panel hot reloads on save, keeping its keyed atoms and, when a save does not load,
its last good version with the error inline ([hot reload](plugin-declarative-ui.md#hot-reload)).
A running worker restarts on the new code; what it keeps in `storage` is on disk, so it survives
the restart, while its in-memory state does not.

For TypeScript, run `orca plugin types <dir>` once (or let `orca plugin dev load` do it): it
writes Orca's typings and a tsconfig to extend into `.orca/types/`, which ignores itself in Git.
They cover every surface: the components `orca` module, the global `orca` (`window.orca`) of
panels and custom editors, and `import type { OrcaWorkerApi } from 'orca/worker'` for a worker's
`activate(orca)` (in JavaScript, `/** @param {import('orca/worker').OrcaWorkerApi} orca */`).
`orca.host.call` checks each method's params and result, and only offers the methods your
surface may call; `orca.events.on` types each [event payload](plugin-host-api.md#events).
Development folders skip every `.orca/`, `.git/` and `node_modules/`, at any depth (such as a
nested `build/node_modules/`): they never count toward the size limits below, and editing them
never re-reviews the plugin or remounts its frames. An install still hashes every file it copies
except the root `.git/`, so do not commit them.

A plugin folder holds at most 2,000 files and 50 MiB in total. A panel or custom editor `entry`
is at most 10 MiB, and each `.ts`, `.tsx`, `.mts` or `.jsx` file Orca transpiles at most 1 MiB;
bundle or split anything larger.

In the desktop app, a panel's or custom editor's `console.error` and `console.warn`, uncaught
exceptions and unhandled rejections (and a components panel's render or mount errors) also land
in `orca plugin logs`, as `[frame] <file>:<line> <message>` with the path relative to the plugin
folder and stack traces shortened the same way. At most 20 such lines per plugin every 10 s are
kept; past that one notice is logged and the rest are dropped. Requests Orca blocks (anything off the plugin's
own files, refused by the frame's network fence or content policy) do not count toward that:
they are logged once per kind and origin with a count, every 5 s and when the frame closes, such
as `[frame] blocked font-src https://unpkg.com (x48): plugin frames have no network`. `orca plugin dev inspect
<publisher.id>` opens DevTools for each of the plugin's open frames.

## 3. Validate

```sh
pnpm validate:plugin path/to/plugin
# or, without an Orca checkout:
orca plugin validate path/to/plugin
```

`orca plugin create <dir> --template <theme|terminal-theme|icon-theme|syntax|language-pack|editor|panel|components|worker-panel>`
scaffolds a plugin that passes these checks, and `orca plugin inspect <dir>` shows what it would be
allowed to do and its content hash.

This runs the manifest checks Orca runs, strictly: unknown keys, limits, contributions beyond the
execution profile, an `engines.orca` too low for the fields used, and that every file the
manifest names (icon, panel and editor entries, themes, syntaxes, translations, templates)
exists inside the plugin and fits its size limit. On a catalog it also
checks that listed images exist and fit. It warns when the manifest still declares the deprecated
`publisher`, and, in a Git repository, when that value is not the owner of the `origin` remote.
Warnings do not fail the check. Run it in CI for the plugin and catalog repositories.

It also reads the host calls in the code the worker, panel and editor entries ship (their
imports and `<script src>` files, literal `orca.host.call('name')` names only, as bundlers keep
them; comments are ignored). A call fails the check when this Orca has no such method
(unreleased or misspelled), unless the plugin calls `orca.host.has` anywhere, or when it is
still proposed, unless the plugin checks that name with a literal `orca.host.has('name')`; then
it is a warning. A method newer than your
`engines.orca` or one that surface cannot call is a warning, because a text scan cannot see
guards or which code a surface runs: raise `engines.orca` to the release it names, or guard the
call with `orca.host.has(name)`. Guards count plugin-wide, not per call. A deprecated method is
a warning starting `deprecated host method <name>`. The Orca plugin directory runs this
against the latest Orca release, so a method that release does not have holds your listing
until it ships, and it shows you the warnings. Each minor's first release is in the
[host API reference](plugin-host-api.md#stability-and-deprecation).

The two report failure with different exit codes. `pnpm validate:plugin` exits `0` when every
file is valid, `1` when any is invalid or missing, and `2` when no path is given.
`orca plugin` commands exit `0` ok, `1` error (such as a missing path), `2` the plugin is
invalid (`plugin_invalid`), and `3` approval is needed.

## 4. List it in the Orca plugin directory

1. `orca plugin validate .` passes, and the plugin is committed and pushed to the GitHub
   repository whose owner matches `publisher`.
2. Commit the new `version` in `orca-plugin.json`, then tag that commit and push the tag:
   `git tag -a v1.2.0 -m v1.2.0 && git push origin v1.2.0`.
3. Add the `orca-plugin` topic to the repository: `gh repo edit <owner>/<repo> --add-topic orca-plugin`.
4. Check its listing at `https://orca.dev/plugins/<owner>/<repo>`.

## 5. Publish to a catalog

A catalog is a Git repository with `orca-catalog.json` at its root that lists plugins and pins
each release to an exact commit and file hash, so Orca refuses bytes the catalog did not vouch
for. Plugins in Orca's official and community catalogs must follow the
[plugin listing policy](plugin-listing-policy.md), starting with being free to install and use.

1. Commit the plugin and run `orca plugin release-entry .` in its directory (or
   `pnpm validate:plugin path/to/plugin` from an Orca checkout). It prints the
   release entry for `HEAD`: version, full commit SHA, `contentHash`, execution profile, minimum
   Orca, contribution summary, capabilities and file types, plus the `source.path` when the plugin
   is a subdirectory of its repository. Every field must match
   what Orca finds at install, so paste it rather than writing it by hand. Uncommitted changes are
   not part of the entry.
2. Add or update the plugin's entry in the catalog's `orca-catalog.json`, newest release first:

   ```json
   {
     "id": "acme.gleam-syntax",
     "source": {
       "kind": "git",
       "url": "https://github.com/acme/orca-gleam-syntax.git",
       "ref": "main"
     },
     "categories": ["languages"],
     "releases": [{ "...": "the printed entry" }]
   }
   ```

   The `id` is `<publisher>.<manifest id>`. In your own catalog you choose the publisher; use the
   repository owner, as the official and community catalogs do.

   `commit` must be a full 40-character SHA. A tag or branch name is refused by validation and
   skipped by Orca. Keep the previous release listed when you raise `engines.orca`, so older
   Orca still has something to install.

   **One repository can hold many plugins.** Put each in its own directory, such as
   `plugins/gleam-syntax/orca-plugin.json`, and add `"path": "plugins/gleam-syntax"` to its
   `source`; validating that directory prints the `path` to use. Orca installs only that
   directory, and its `contentHash` covers only its files, so commits to sibling plugins never
   change it. Moving a plugin to another directory counts as a different repository.

3. Run `pnpm validate:plugin path/to/catalog` and regenerate the older
   `orca-marketplace.json` as described in the [catalog reference](plugin-catalog.md#clients-before-format-2).
4. Users add the catalog under Settings → Plugins → ⋯ → **Catalog sources…** with its Git URL and ref.

Users approve a plugin once per level of access. An update from the same repository that asks
for nothing new, code changes included, installs without asking again and stays enabled. Orca
asks again, listing what is new, when an update adds a capability, raises the execution profile,
adds a command, shortcut, panel or event subscription, ships virtual machine recipes, or comes from
a different repository.

With **Update plugins automatically** on (the default), Orca installs such updates for enabled
catalog plugins by itself, checking at startup and every 6 hours. A release installs only once it
has been listed for 12 hours, or at once from the official catalog, so a takedown has time to land.
Only pinned catalog releases (a `releases` entry with its commit and content hash) install by
themselves; a listing without one updates only when the user clicks Update. This includes
full-access plugins: an update that asks for nothing new runs its new code with the access the user
already granted, the same way an editor's extensions update. Turn the setting off to review every
update. An update that needs approval is not installed: the current version keeps running and the
plugin shows **Update needs review**.

## Planned contribution points

These `contributes` keys are reserved: a manifest may list them only as empty arrays until
their format ships. Each is planned as declared data that Orca renders and enforces, not
arbitrary plugin UI:

- `taskSources`: issue and task providers such as Asana, Linear or Jira, filled by a worker.
- `connections`: account providers with a host-run sign-in.
- `agentHarnesses`: new coding-agent harnesses described as data.
- `sidebarCards`: declarative left-sidebar cards whose values a worker updates.
- `skills`: agent skills shipped as files.
- `hooks`: agent lifecycle hooks for the agents Orca launches.

`skills` and `hooks` will mean what they mean in agent-plugin formats such as Claude Code's. Orca does not reserve `agents`, because those formats use it for subagent files.

See [the manifest reference](plugin-manifest.md#planned-contribution-points) for details.

## Memory provider plugins

An external memory provider is contributed by a `trusted-worker` plugin in
`contributes.memoryProviders`. Orca owns configuration, credential storage, per-bot authorization
and the RPC boundary; the plugin owns recall/write/forget, shared knowledge and the actual memory
service (including creating a bank for a bot when provisioning).

```json
{
  "contributes": {
    "memoryProviders": [
      {
        "id": "example-memory",
        "name": "Example Memory",
        "summary": "Optional summary shown in settings",
        "recallTimeoutMs": 5000,
        "retainTimeoutMs": 15000,
        "capabilities": {
          "autoInject": true,
          "autoRetain": true,
          "sharedKnowledgeBase": false,
          "autoProvisionBotKey": true,
          "nativeMemoryMigration": true
        },
        "adminConfigSchema": [],
        "botConfigSchema": []
      }
    ]
  }
}
```

`capabilities` has four required booleans when the block is present: `autoInject`, `autoRetain`,
`sharedKnowledgeBase` and `autoProvisionBotKey`. Optional boolean capabilities such as
`nativeMemoryMigration` and `sharedKnowledgeDocs` are displayed as badges and unknown boolean keys
are retained. `sharedKnowledgeDocs: true` advertises the optional document-management/delete APIs;
older providers that only implement the original five shared-knowledge methods keep working and
report an explicit degraded result for hosted document operations. A provider
without `nativeMemoryMigration: true` (including legacy plugins) is reported as `supported: false`
by migration preview and is not offered native memory migration. A plugin that omits `capabilities`
is supported as a legacy plugin: Orca substitutes conservative defaults and reports
`capabilitiesDeclared: false` on `list`, `diagnose` and `initializeAuthorizedBots`.

### Diagnose

`memoryProviders.diagnose` accepts `{ providerId, botId?, callerSessionId?, actingBotId? }` and
returns `{ providerId, enabled, status, classification, capabilities: { declared, supported } }`.
`getStatus` may return `failureKind` from `unreachable`, `invalid_credentials`,
`missing_capability`, `rate_limited`, `misconfigured`, `timeout` or `unknown`; otherwise Orca
classifies status messages by common status codes and phrases. Feedback is sanitized before it
leaves the host: configured secret values are replaced with `[redacted]`, secret fields are removed
from `details`, messages are capped at 1000 characters and `details` is depth-limited.

### Authorized bot initialization

`memoryProviders.initializeAuthorizedBots` is owner-only and accepts
`{ providerId, botIds?, selectedBotIds?, rotate? }`. When `selectedBotIds` is given it is the
explicit owner selection for first-time onboarding: every id must exist and must not already be
bound to a different provider, and `botIds`/`selectedBotIds` are mutually exclusive. A successful
explicit selection binds the bot with `externalMemory.on: true` and
`externalMemory.providerId: providerId`; unselected bots and bots bound elsewhere are untouched.
Without `selectedBotIds`, only bots already authorized for the provider are targeted.

For each target bot Orca calls the plugin's `provisionBotKey` worker method with
`{ botId, botName, adminConfig, adminSecrets, existingBotConfig, authorization }`, where
`authorization` is `{ granted: true, operation: 'provisionBotKey', caller, scope, providerId, botId,
selection? }`. `selection: 'explicitly_selected'` is present only for explicit onboarding
selection. The plugin must create or reuse the bank bound to `botId` and return
`{ botSecrets, botConfig? }`; the host validates the result, removes secret fields from `botConfig`,
rejects a `uniquePerBot` value already bound to another bot, stores `botSecrets` in the keychain,
merges non-secret `botConfig` into the bot while preserving `on`, `autoInjectMode` and
`linkedProjectKeys`, and never returns secrets or writes them to logs. Initialization is
idempotent unless `rotate: true`; a failure for one bot does not stop the remaining bots.

### Per-bot native memory migration

Migration is owner-only, explicit, preview-first and per bot:

- `memoryProviders.previewMigration { providerId, botIds }` reads `MEMORY.md` and
  `memory/**/*.md` under each explicitly listed bot's home read-only. Missing bot ids are rejected
  instead of being ignored; source files are read only when the bot is authorized, the provider is
  enabled and the bot folder is contained inside the bots root. Symlinked source files/directories
  and paths escaping the bot home are rejected as `source_unreadable`, never followed. Preview
  returns a source summary (paths, sizes, hashes, digest; never raw memory text), per-bot blockers
  (`not_authorized`, `provider_disabled`, `source_unreadable`, `no_source`,
  `migration_in_progress`, `migration_state_conflict`), an `already_migrated` status only for a
  completed record with `recallVerified: true` whose source digest and current target fingerprint
  (provider identity/config and bot config/secret presence) both match, or a `previewToken`
  (15 minutes) bound to the source digest and target fingerprint. Preview never calls provider
  `write`/`recall` and never writes bot files. Preview state writes are serialized in the config
  store: an in-flight confirmed claim (`previewed` with a `claimToken`) cannot be overwritten or
  cancelled by preview, and a blocked or repeated preview preserves an explicitly confirmed
  unfinished obligation instead of silently clearing it. A provider without
  `nativeMemoryMigration` returns `supported: false`.
- `memoryProviders.confirmMigration { providerId, confirm: true, bots: [{ botId, previewToken }] }`
  re-verifies authorization, token, expiry, source digest and target fingerprint before any write.
  Stale/expired previews (`stale_preview`, `expired_preview`), unauthorized bots (`not_authorized`),
  missing capability and provider failures are reported per bot without partially writing that bot.
  Each file is written through the existing worker `write` method with
  `{ ctx, content, uri: 'native-memory/<path>', title, metadata: { source: 'native-memory', path,
  sha256 }, auth, authorization }`, where `authorization` is `{ granted: true, operation:
  'migrateBotMemory', caller: 'host-owner', providerId, botId, sourceDigest }`. Orca then calls
  `recall` with a probe derived from the source; only a verified match is marked `migrated` with
  `recallVerification: { verified, matchedCount }`. A confirmed claim is recorded before provider
  writes and blocks preview, takeover readiness and cancellation while in flight. A failed attempt
  is recorded as `failed` and blocks takeover until re-previewed and verified or cancelled. A
  completed record is considered verified only while `recallVerified` is true and its
  `targetFingerprint` still matches the current target; changing the target bank requires
  re-preview and confirmation. Original files are never modified or deleted, and secrets and raw
  memory text are not echoed in responses or logs.
- `memoryProviders.cancelMigration { providerId, botIds? }` cancels previewed, failed, or completed
  migration state (including abandoning unverified or old-target completed state) without calling
  the provider. It never cancels an in-flight confirmed claim.

### Global external memory takeover

`memoryProviders.getGlobalTakeover` reports global takeover state and per-bot readiness. Every
configured bot must be authorized for an installed, enabled provider that supports the session
callbacks without exposing secrets, has a usable session MCP configuration, has all required
admin and bot config/secret fields, and has no failed, confirmed unfinished/claimed preview, or
unverified/stale-target completed migration record. An unconfirmed pure preview or cancelled
record does allow takeover. Providers with `autoInject: false` / `autoRetain: false` are still
ready. A bot list with no bots blocks takeover with `no_bots`.

`memoryProviders.setGlobalTakeover { enabled, confirm }` is host-owner only and requires
`confirm: true`. Enabling re-checks readiness and rejects when any bot is not ready; disabling is
always allowed. The final enable write is serialized through the config store and rejects if the
bot roster/authorization or migration/config state changed during the readiness check. Config
read or write failures never clear the last valid takeover state or overwrite an existing config.
While takeover is active, new sessions skip native `MEMORY.md` / `memory/`
injection, native memory updates, and native memory tidy-up, and native memory edit/forget/undo
RPCs and session search are rejected. Existing native files, SOUL, history and non-memory tools
stay intact, and bot authorization is not changed. External memory recall/retention continues to
use each bot's own provider bank; provider failures never fall back to native writes. Migration
remains explicit and optional.

### PRBot project authorization and project knowledge

Project/PR bot authorization is a host-owned, explicit owner action stored in the memory-provider
config file (`prBots`), independent of provider logic:

- `memoryProviders.listPrBots {}` lists authorized PRBots, `memoryProviders.grantPrBotProject
  { botId, projectKey }` grants one project to one bot, and `memoryProviders.revokePrBotProject
  { botId, projectKey? }` revokes it. These are owner-only. Each PRBot can be bound to at most one
  project; granting a second project is rejected and preserves the original binding. A project can
  have any number of PRBots. Grants never change a bot's own `projectId` or bot records.
- A PRBot call must come from the host-local RPC path (never a paired device), present an Orca
  session-evidence identity (`orchestrationCompatibilityEvidence.agentSessionId` resolved by the
  host admission path, not a self-reported request parameter) that resolves to the authorized
  bot's own chat session (not a worker, look, tidy or synthetic session). Any supplied
  `callerSessionId`, `botId`, `projectKey` or `actingBotId` must match the resolved session and
  stored authorization. Normal bot-chat permissions do not imply PRBot management rights, and a
  revoked or redispatched session is rejected on replay. Owner/desktop callers may grant and
  revoke PRBots but cannot bypass these PRBot checks to read or mutate project knowledge.
- `bindProjectKb`/`unbindProjectKb` also accept a local desktop owner caller, proved from the
  trusted RPC transport context (desktop runtime main-frame call with a window key, no paired
  device, plugin or teammate caller scope) and gated by `host-admin` + `ownerOnly`. Remote/paired
  devices, CLI, ordinary bots, workers and plugins are rejected before any provider or config
  write; a denied caller never falls back to the owner path. The owner path takes explicit
  `providerId`, `projectKey`, `botId`, an `expectedBankId` and (bind) an existing project KB,
  verifies the provider is installed, enabled and supports shared knowledge, that the Bot is
  authorized for that provider, that the KB belongs to the project, and only allows
  `permission: "ro"`. `expectedBankId` is a consistency precondition only: the host compares it
  with the Bot's current real provider Bank before any provider write and rejects a mismatch
  (including a missing value) without calling the provider; it never grants access and the
  provider write target is always resolved from the Bot's stored configuration, never from the
  parameter. One provider link/unlink call represents the Bank, and the host updates and revokes
  worker memory grants for every Bot sharing that Bank in the same provider. It applies the same
  stale-binding checks during the provider call. Document operations and `deleteProjectKb`
  remain PRBot-session-only.
- Project knowledge operations are `createProjectKb`, `listProjectKbs` (agent PRBot path),
  `listProjectDocuments`, `getProjectDocument`, `createProjectDocument`, `updateProjectDocument`,
  `deleteProjectDocument`, `deleteProjectKb`, `bindProjectKb` and `unbindProjectKb`. They take a
  provider id plus a project target resolved from the stored PRBot authorization; owners cannot
  select an arbitrary project for these operations. A PRBot can start from zero project KBs and
  zero Bank links: `createProjectKb` calls `ensureProjectKB` for its authorized project,
  `listProjectKbs` for an agent caller lists project KBs before linking by querying
  `listLinkedKBs` without a bot filter and keeping only the authorized project, and
  `createProjectDocument` with no `--kb` ensures the project KB first. Before any update, delete,
  `deleteProjectKb`, bind or unbind, the host resolves the target from the provider
  (`getDocument`/`listLinkedKBs`) and rejects missing or cross-project document/KB targets before
  calling a mutating provider method; this also allows the first bind of an unlinked project KB.
  Provider responses are re-checked so a document or KB belonging to another project is never
  returned or changed.
- For `bindProjectKb`/`unbindProjectKb`, the PRBot target defaults to its own Bot; an optional
  `botId` may target another Bot that belongs to the same authorized project (verified through the
  provider project links/project identity). Other project knowledge operations reject another
  `botId`, so a PRBot cannot edit another bot's records or another project.
- PRBots can call the same operations from their own chat through the Orca CLI:
  `orca memory project <list-kbs|create-kb|list|get|create|update|delete|delete-kb|bind|unbind>
  --provider <id>` with flags `--kb`, `--document`, `--title`, `--content`, `--path`, `--query`
  and `--permission` (and optional `--bot` for bind/unbind targets). The command requires the
  injected Orca agent session id and refuses remote selectors; it is available only from a PRBot's
  own chat session.
- The memory settings page keeps owner-only listing, grant and revoke controls, and can create a
  project KB, link or unlink Bot Banks (saving and reading back through the owner path above),
  and designate or revoke manager PRBots. It does not run document operations from the desktop
  owner session; document management stays with the project's authorized PRBot chat. Unlinking a
  Bot Bank never silently changes manager PRBot grants; removing all links offers a separate,
  explicitly confirmed flow that lists the manager revocations and keeps the knowledge base.
- `bindProjectKb { botId, permission? }` calls `sharedKnowledge.linkBotToProjectKB` for the same
  project and records the project key in the bot's `externalMemory.linkedProjectKeys`;
  `unbindProjectKb` calls `unlinkBotFromProjectKB` and removes it. Binding/unbinding advances the
  bot tools epoch and revokes active worker memory grants for that bot so old MCP tokens cannot
  keep recalling after an unlink. Documents already written to the provider remain; unlink only
  removes recall access for the bot.
- The PRBot caller and any same-project target Bot must either have no configured
  `externalMemory.providerId` or use the requested provider. Both ends are checked before the
  provider is used and rechecked after awaited validation, ownership and link steps, so a provider
  change while an operation is waiting is rejected before any later provider or config write; the
  rejection does not echo the mismatched provider id. A self-binding PRBot whose Bot already
  belongs to another project cannot bind that Bot's own Bank to a separately authorized project; a
  Bot with no preset project (zero-KB initialization) and a same-project target remain valid.
  Configuring a Bot for one provider and binding or linking its Bank through another provider is
  rejected, so Bank ownership cannot be mixed across providers.
- The legacy `memoryProviders.syncProjectKb` host path accepts delegated bots only when the caller
  is also a trusted, currently authorized PRBot for the derived project. When `directory` is
  supplied, the host resolves its canonical project key without using the request's `projectKey`
  as a fallback; an active target Bot must belong to that canonical project key, and an
  unverifiable or mismatched directory is rejected before `ensureProjectKB`, `ingestProjectDocs`
  or `linkBotToProjectKB` runs. Host-owner sync keeps its owner path, and an explicit `projectKey`
  never overrides a directory's identity for delegated calls.
- The provider SPI keeps the original five required shared-knowledge methods
  (`ensureProjectKB`, `ingestProjectDocs`, `linkBotToProjectKB`, `unlinkBotFromProjectKB`,
  `listLinkedKBs`). Optional document/KB methods are `deleteProjectKB`, `listDocuments`,
  `getDocument`, `createDocument`, `updateDocument`, `deleteDocument` with
  `SharedKnowledgeDocument { documentId, projectKey, kbId, title, content, path?, updatedAt? }`.
  Plugins advertise them with `capabilities.sharedKnowledgeDocs: true` and implement the matching
  `sharedKnowledge.*` worker methods; Orca never hardcodes a specific memory provider. Missing
  capability or methods degrade explicitly (`provider_missing_shared_knowledge_docs`,
  `provider_missing_shared_knowledge_delete_kb`, `provider_missing_shared_knowledge` or
  `provider_disabled`) instead of pretending success. Revoking a PRBot immediately rejects replay
  of its old session, leaves other project authorizations and provider content intact, and
  provider errors are redacted before reaching clients.

### Worker memory binding and terminal instances

Orca-dispatched structured Codex and DSH workers receive their bot identity only from trusted host
dispatch records, never from the working directory, client-supplied headers or session ids implied
by a tool call. A structured worker session is bound to the dispatch that created it and to the bot
owning the dispatch creator's chat session; only active `pending`/`dispatched` records whose creator
is a valid bot chat resolve a bot. Ended or failed dispatches, dispatch creators that are workers,
coordinator rows, prior dispatch rows and same-home or same-directory fallbacks never grant memory
identity to an unbound worker. Reused or redispatched workers are rebound to the latest dispatch,
and superseded bindings stop authorizing memory tools; each binding and grant is tied to its
dispatch instance.

Worker memory tools are host-managed MCP servers issued by the relay at
`/memory-mcp/<provider>/mcp` with a per-session bearer grant bound to the bot and resolved scope.
The grant is valid only while the bot has external memory enabled for the active provider, the
provider is installed and enabled, and the resolved scope still matches the live configuration,
provider endpoint, authorization and operation table. The workspace or working directory never
grants memory identity or project access. A worker bound to the bot's own project gets
`botPrivate: rw`, `sessionScratch: rw`, and—only while the active provider verifies the project
link through `sharedKnowledge.listLinkedKBs`—`botProject: rw` and `projectShared: ro`. A worker
linked to another project gets `projectShared: ro` and `sessionScratch: rw` only while that link is
provider-verified (and no `botPrivate`); stale `externalMemory.linkedProjectKeys` entries fail
closed. A worker without a project binding gets `botPrivate: rw` and `sessionScratch: rw` with no
project scope. Shared project knowledge remains read-only; worker scopes never gain shared
knowledge-base administration or PRBot management rights. Normal bot chats use the same
verified-link intersection: `botProject` is granted only when the chat's own project matches and
the provider verifies its project link, and `projectShared` is read-only (`ro`) only while the
current project matches the chat's own project or an explicit `externalMemory.linkedProjectKeys`
entry and the provider verifies the link; a provider link alone, without that own-project match
or explicit linked key, does not grant shared access. Unverified links, stale
`linkedProjectKeys`, unlinked Bots or a changed provider fail closed to `none`. Directory project
identities are resolved per request (shared only within one resolution and in-flight lookups),
not cached across requests: when the same directory later maps to a different repository or
project, subsequent scopes and issued grants fail closed and old terminal grants are revoked as
`project_changed`. A provider link configured with `rw` permission does not widen
normal Bot or Worker shared-document or KB administration rights. Shared project knowledge
remains read-only for Bot chat, structured Worker and terminal Worker memory tools; management
tool names are rejected with 403 before argument or `toolOperations` evaluation, and worker/bot
scopes never gain shared knowledge-base administration or PRBot management rights through the
relay or the legacy `memoryProviders.*` entry points. Session scratch remains isolated per worker
session.

Orca-launched Codex and DSH terminal workers also receive memory tools through a host-issued
terminal-instance channel. The channel is bound to the real terminal handle, its live process
incarnation, the trusted dispatch bot and provider, the upstream MCP configuration, the original
permission ceiling, the project key and an expiry (12 hours by default), and records
`created`/`continued`/`revoked` audit events. A fresh terminal gets a per-dispatch `terminal`
binding and channel; each binding carries its own session scratch, which ends when that dispatch is
released or superseded, while the process channel persists only for the same live process and bot.
Fresh Codex terminals receive an environment-variable bearer reference, never the token in argv or
config files. Fresh DSH terminals receive a session-level `--patch` YAML overlay with an
`@deepseek-ai/dsh-mcp-client` streamable-HTTP server and an environment-variable bearer expression;
structured DSH sessions continue to use the ACP MCP path.

Same-Bot continuation is permitted without restarting or spawning a terminal only when the
existing Orca terminal handle, live process incarnation, bot, provider/bank config and project
authorization still match an active, unexpired channel. The continuing process uses the current
dispatch's binding session and isolated scratch, receives only the intersection of current live
permissions and the original channel ceiling, and releases the old dispatch's temporary
authorization; the channel audit records the continuation. Adoption while no active binding exists
returns 403 pending without revoking the channel bearer. Cross-Bot takeover, a changed process,
closed/revoked/expired channel, or changed provider configuration or project invalidates the
channel permanently; old bearers fail closed and are never revived. An adopted process without a
valid same-Bot channel reports a memory gap requiring a fresh worker terminal; Orca never injects
memory tools into an unknown process or silently replaces it.

The relay derives every identity value from the live grant and never trusts client-supplied
`x-orca-memory-*` headers. A request that carries any `x-orca-memory-*` header which does not
exactly match the live grant's value—including unknown names such as `x-orca-memory-actor-id`, a
different Bot/session/dispatch/run/worktree identity, or a stale scope JSON—is refused with 403
`Memory tool call cannot override trusted Orca memory identity.` before the provider is contacted,
and no upstream call is made. For HTTP upstreams it accepts JSON-RPC MCP requests (single or array),
allows read/list/initialize-style protocol methods and authorizes `tools/call` requests before
contacting the provider. When the session MCP configuration declares `toolOperations`, it is the
complete allowlist for `tools/call` (`{ name, access: 'read' | 'write', scope?: 'botPrivate' |
'botProject' | 'projectShared' | 'sessionScratch' }`), including an empty list that allows no
tools; changing that table invalidates existing grants. When `toolOperations` is omitted, only the
basic `recall` (read) and `write` (write) operations are permitted—management and unknown tool
names are refused, never inferred. Arguments must not try to override bot, bank, project,
knowledge-base, session, owner, workspace, permission, dispatch, run, worktree, actor or caller
identity at any nesting depth (and deeper than 64 levels); excessively deep argument trees are
refused too. Unknown or disallowed operations and operations outside the resolved scope are
refused with 403 without an upstream call. Worker sessions reject stdio session MCP
configuration; bot chat sessions keep their existing stdio support.

### Dispatch identity and released-dispatch verifier tools (S08)

`MemoryScopeContext` carries four additive optional fields alongside the existing `botId`
(target Bot), `actorId` (host account/acting user, unchanged meaning), `projectKey` and effective
`permissions`: `caller?: { kind: 'worker' | 'bot' | 'user'; id: string }`, `worktreeId?: string`,
`runId?: string` and `dispatchId?: string`. Older plugins that ignore these fields keep working.
The host only emits them from trusted records: an active structured or terminal Worker gets its
binding `dispatchId`, the `dispatch_contexts.run_id` of that dispatch, the worktree from its
binding or `worker_dispatches` (a recorded mismatch fails closed), and
`caller: { kind: 'worker', id: sessionId }`; a trusted unbound Worker resolves the same way; a Bot
own-chat session gets `caller: { kind: 'bot', id: botId }`. When no trusted source exists the
field is omitted—never fabricated. Hooks and MCP tools for the same dispatch receive the same
context.

When forwarding to a plugin HTTP upstream the relay sends the full context as canonical ASCII JSON
in `x-orca-memory-scope` (non-ASCII characters escaped as `\uXXXX`) and mirrors the identity as
separate headers so callers never conflate `caller` with `actorId`: `x-orca-memory-worktree-id`,
`x-orca-memory-run-id`, `x-orca-memory-dispatch-id`, `x-orca-memory-caller-kind` and
`x-orca-memory-caller-id`. IDs in the mirror headers are percent-encoded with
`encodeURIComponent` (they may contain `:` and non-ASCII characters); decode them with
`decodeURIComponent`. `x-orca-memory-scope` is the authoritative complete context; a mirror
header is present only when its field is present in that context.

The generic host entry for released dispatches is the `memoryProviders.dispatchTools` RPC method;
the main Bot's CLI path is `orca memory dispatch --dispatch <id> [--json]` (run from its own chat;
the host injects the authenticated session evidence and the CLI sends only `{ dispatchId }`).
Its params are strictly `{ dispatchId: string }`: clients select only the target dispatch
reference and perform the business read/write through the returned MCP server; they cannot pass a
caller, session, permissions, directory or TTL to influence authorization. The caller identity is
injected by the authenticated host channel: an agent session caller is verified from the host
session evidence (`ORCA_AGENT_SESSION_ID`) and must be the original dispatch main Bot's own chat
with current ownership of and a verified link to the original project. A person caller is an
authenticated desktop/owner caller, or a shared-teammate human on a paired device whose
`bot-share` caller scope targets the original Bot and whose accepted account share is still usable.
The method is shared with `SHARE_SELF` (teammate class `own`), so bot-share admission reaches the
handler; the handler itself still requires the accepted share of the target Bot and rejects a
missing/revoked share with `caller_not_allowed`. `SHARE_SELF` does not itself grant private memory
or cross-Bot access: a caller scope naming another Bot (even when that account also holds a usable
share of that other Bot), a missing accepted share of the target Bot, or a share removed after
issuance all fail with `caller_not_allowed` and zero upstream forwards; shared humans still receive
`botPrivate: 'none'` and `botProject: 'none'`. Worker sessions, other Bots, forged params and
unauthorized callers are rejected. The original dispatch is located from its `dispatch_contexts`
record and recorded worktree (never from today's directory or a newer dispatch).

The first time a Worker dispatch resolves an HTTP session MCP configuration, the host records an
immutable dispatch binding snapshot keyed by `dispatchId` (first write wins): Bot, project
(`projectKey`, `projectName?`, `repoRoot?`), worktree, run, concrete Worker permissions, Provider id,
`botConfig` and the upstream MCP configuration. Verifier access (`memoryProviders.dispatchTools`)
always resolves the target from that snapshot plus the dispatch record; missing or conflicting
snapshots fail with `invalid_dispatch` and never fall back to the current directory, a newer
dispatch, the Bot's current mapping or a newly created Bank. Redispatching, starting a new run,
switching the Bot's Provider, changing project mapping or clearing the Bot's linked properties does
not reroute or rewrite D1: the current Provider must still be active and its current configuration
must match the snapshotted upstream, and the project link is re-verified with the snapshotted
Provider binding, otherwise the entry or a later recheck fails with `project_not_authorized` or
`provider_unavailable` and zero upstream forwards. Automatic/worker grants for the latest dispatch
continue to use their own current binding. The result is
`{ ok: true, botId, dispatchId, runId, worktreeId?, ctx, tools }` or
`{ ok: false, reason, message }` with `reason` one of `invalid_dispatch`, `invalid_caller`,
`worker_caller`, `caller_not_allowed`, `project_not_authorized`, `provider_unavailable` or
`tools_unavailable`. Before granting and again after reading each forwarded request body the host
re-checks the original binding, caller identity, accepted share, current project ownership/link
and live Provider configuration; revoking the main Bot's current project ownership, the project
link/provider configuration, the human's account share or the caller's authorization makes the
issued token fail with 401/403 and zero upstream forwards. Old credentials, tokens issued before a
revocation, forged identity args/headers and impersonated callers all fail with zero upstream
forwards.

Snapshot timing, cleanup and restart limits: the snapshot exists only after that Worker dispatch
resolves HTTP session MCP tools (a dispatch released before any Worker resolution has no snapshot
and is rejected as `invalid_dispatch`); it is first-write-wins and is not rewritten by later
redispatches, Provider changes or project mapping edits. The store is process-local in-memory,
cleared as a whole by `MemoryProviderService.dispose()` (not per dispatch on release), and lost on
process restart. A restarted host therefore cannot serve released dispatches without a fresh
recorded snapshot; this is an explicit limit, not a fallback to current directory/Provider/Bank.
The snapshot contains no host-issued Worker relay grant token and no caller authorization; it
retains the original Provider upstream configuration (including that Provider's own headers
returned by `getSessionMcpConfig`) only as sanitized internal config-matching material:
session-scoped auth headers (`authorization`, `proxy-authorization`, `cookie`, `set-cookie`) are
stored as `<session-scoped>`, credential-like headers (`x-fake-key`, `x-orca-bot-key`, etc.) and
args/env are stored as `sha256:<hex>` hashes, secret `botConfig` keys are dropped, and
non-sensitive static headers such as bank selectors are kept for matching only. Current config
validation requires a non-empty session auth header and matching URL/transport/toolOperations and
static header/arg shape, so a Provider that issues a different per-session Bearer credential (for
example a loopback MCP server credential) remains compatible while static header or Provider
drift returns `provider_unavailable` with zero forwards. Snapshot material is never exposed in the
RPC result, MCP client tools, lifecycle events or logs: the client receives
only the host relay URL and its own short-lived grant bearer (or env reference). Every verification
calls the currently active Provider's `getSessionMcpConfig` again and requires it to match the
snapshot; old configuration alone is never treated as current authorization.

The same post-body, pre-forward gate applies to Worker session grants. Structured worker grants
re-run full scope validation after the request body arrives: if project authorization narrows or
disappears or the Bot's Provider/config changes while the body is in flight, the request is
rejected (401) with zero upstream forwards. Terminal channel grants re-run channel validation at
the same point: a narrowed current scope replaces the grant context so an operation no longer
allowed is refused (403) with zero upstream forwards, while a Provider/config change revokes the
channel (`provider_changed`/`provider_config_changed`) and aborts the in-flight call (404/401)
with zero upstream forwards.

Verifier permissions never exceed current authorization and never fall back to a private bank:
they are derived from the original concrete Worker snapshot intersected with current authorization.
`intersectMemoryPermissions(snapshot, current)` takes the minimum per scope (`none < ro < rw`), so
an original `ro` never becomes `rw` and an original `none` is never restored. The main Bot verifier
uses current ceiling `{ botPrivate: 'rw', botProject: ownMatch && projectLinked ? 'rw' : 'none',
projectShared: projectLinked ? 'ro' : 'none', sessionScratch: 'none' }`, is rejected with
`project_not_authorized` when it no longer owns the original project or the snapshot had
`botProject: 'none'`, and receives only the per-scope intersection (for example snapshot
`{ ro, ro, ro, rw }` yields `{ botPrivate: 'ro', botProject: 'ro', projectShared: 'ro',
sessionScratch: 'none' }`). The human verifier uses current ceiling `{ botPrivate: 'none',
botProject: 'none', projectShared: projectLinked ? 'ro' : 'none', sessionScratch: 'none' }`, is
rejected when the snapshot had `projectShared: 'none'`, and receives only the intersection (for an
ordinary snapshot `{ rw, rw, ro, rw }` that is `{ none, none, ro, none }`); it also requires a
usable accepted share of the target Bot whose `sharedBotId` matches the target. If the intersection
has no remaining permission the request is rejected rather than granted. Both use
`sessionRole: 'bot-chat'`, with `sessionId` equal to the main Bot chat session or
`dispatch-verifier:<dispatchId>:<accountId>`. `caller.id` is the authenticated principal (Bot id
or the human account id); `actorId` stays the host's default acting account (legacy meaning) and
is not derived from the RPC caller—so a redacted human verifier can show
`actorId: "legacy-actor"` with `caller: { kind: "user", id: "user-accept" }`. The host keeps no
candidate copies, sends no per-item acceptance notifications and makes no acceptance/decision/
promotion logic—those belong to the plugin. Redacted examples:

Human private-bank acceptance is intentionally refused in this contract: the Orca host currently
has no trusted per-user authorization source for a Bot's private bank (account shares grant the
shared project view, not `botPrivate`; the desktop/owner caller and `defaultActorId` are not
independent private-bank grants). Therefore the shared-human and desktop/owner verifier contexts
stay at `botPrivate: 'none'` and `botProject: 'none'`; an acceptance tool scoped to
`botPrivate` is refused with 403 and zero upstream forwards for those callers. Only the
authenticated original main Bot verifier can receive `botPrivate` from the original dispatch
snapshot. If a future host authorization model adds user private-bank grants, it can be consumed
by `resolveDispatchAccess` without changing the plugin context shape; until then callers must not
expect human private-bank acceptance to succeed and must not treat owner defaults, CLI
self-reported session ids or test injection as a substitute.

For SDK contract validation only, `worker-memory-s08-t02-grant-fixture.ts` adds an isolated test
fixture layered on top of the production access check (it is never imported by production code and
production never reads fixture grants). The fixture simulates one explicit human authorization
bound to one account, one dispatch's Bot/project/Provider/Bank/run/worktree, the snapshot upper
bound and an explicit acceptance-tool allowlist, with a controllable clock. It still goes through
the real `resolveDispatchMemoryToolsFor`, relay grant validation, post-body recheck and
`toolOperations` scope enforcement: the fixture user can call only the four listed private
acceptance tools (`experience.list`, `experience.decide`, `experience.promote`,
`experience.getMode`) for D1, while normal `recall`/`write`, `experience.setMode`, unknown tools,
other users, other dispatches, forged identity fields/headers, binding drift, revocation and
expiry are refused with zero upstream forwards. Production regression tests keep the human/owner
private-acceptance path at 403 zero-forward with no fixture grant. The report explicitly
distinguishes this fixture-simulated positive from production (where human real private-bank
authorization remains unimplemented/not verified).

```json
{
  "botId": "bot-a",
  "botName": "Bot Alpha",
  "actorId": "owner",
  "projectKey": "proj-a",
  "worktreeId": "W1",
  "runId": "run-a",
  "dispatchId": "dispatch-a",
  "caller": { "kind": "worker", "id": "worker-codex-session" },
  "sessionId": "worker-codex-session",
  "lineageRootId": "worker-codex-session",
  "sessionRole": "worker-dispatch",
  "permissions": {
    "botPrivate": "rw",
    "botProject": "rw",
    "projectShared": "ro",
    "sessionScratch": "rw"
  }
}
```

```json
{
  "botId": "bot-a",
  "actorId": "user-owner",
  "projectKey": "proj-a",
  "worktreeId": "W1",
  "runId": "run-a",
  "dispatchId": "dispatch-d1",
  "caller": { "kind": "bot", "id": "bot-a" },
  "sessionId": "chat-bot-a",
  "lineageRootId": "chat-bot-a",
  "sessionRole": "bot-chat",
  "permissions": {
    "botPrivate": "rw",
    "botProject": "rw",
    "projectShared": "ro",
    "sessionScratch": "none"
  }
}
```

```json
{
  "botId": "bot-a",
  "actorId": "legacy-actor",
  "projectKey": "proj-a",
  "worktreeId": "W1",
  "runId": "run-a",
  "dispatchId": "dispatch-d1",
  "caller": { "kind": "user", "id": "user-accept" },
  "sessionId": "dispatch-verifier:dispatch-d1:user-accept",
  "lineageRootId": "dispatch-verifier:dispatch-d1:user-accept",
  "sessionRole": "bot-chat",
  "permissions": {
    "botPrivate": "none",
    "botProject": "none",
    "projectShared": "ro",
    "sessionScratch": "none"
  }
}
```

### SDK integration boundary: generic tool chain and mock case mapping

The host side implemented here is the generic entry and trusted-context pipeline; plugin-side
acceptance/deduplication and Bank/document ownership checks stay in the plugin. For a main Bot or
human to reach a released dispatch's plugin tools, the real chain is:

1. Caller invokes the generic entry with only the dispatch reference: the main Bot runs
   `orca memory dispatch --dispatch <id> --json` from its own chat (the host attaches the
   authenticated session evidence), and a human invokes the `memoryProviders.dispatchTools` RPC
   through a desktop/owner or paired-device `bot-share` caller scope; both pass strict
   `{ dispatchId }` params.
2. The host resolves the original dispatch record + immutable binding snapshot, authenticates the
   caller, re-verifies current ownership/link/provider, and routes to the Provider recorded in
   that dispatch's binding (never whichever Provider the Bot currently selects).
3. The result carries an MCP `tools` server entry (relay URL + short-lived grant token) whose
   forwarded requests the plugin receives with the trusted context in `x-orca-memory-scope` and
   mirror headers (`x-orca-memory-worktree-id`, `-run-id`, `-dispatch-id`, `-caller-kind`,
   `-caller-id`) plus `x-orca-memory-provider`. The plugin tool handler then performs its normal
   business call (e.g. recall/write with query/document arguments) against its own trusted
   instance config and verifies per-item Bank/document ownership inside the already-authorized
   request.
4. The model's business tool arguments must contain only business fields: they must not carry
   `dispatchId`, `runId`, `worktreeId`, `caller`, `actorId`, `sessionId`, `botId`, `bank`, etc.
   The host refuses any such identity override at any depth with 403 `Memory tool call cannot
   override bot, bank, project, knowledge base, or session identity.` before any upstream call;
   conflicting client `x-orca-memory-*` headers are refused with 403 `Memory tool call cannot
   override trusted Orca memory identity.`; and unknown RPC params (including `sessionId`,
   `caller`, `permissions`, `worktreeId`, `runId`, `launchDirectory`, `ttlMs`) are rejected by the
   strict `{ dispatchId }` schema.

Mapping from the plugin mock cases to the real host contract: the mock case's illustrative
`targetDispatchId` corresponds to the real RPC param `dispatchId` (CLI `--dispatch`), not a
business tool argument; the mock's `FORBIDDEN` outcome corresponds to the host refusal errors and
zero-upstream-forward guarantees above (403/401 at the relay or `{ ok: false, reason }` at the
entry), which the plugin will observe only as a rejected request—never as a forwarded call. The
plugin's acceptance handler uses the v1 flat trusted context fields plus its own business params;
it does not receive, and must not require, a host candidate list or per-item notification.

MCP-relay-only plugin wiring (not implemented in this host change): a plugin that works only
through the relay must register/export its memory MCP tools on its upstream MCP endpoint (so
`tools/list`/`tools/call` are answered) and handle relay-injected trusted scope headers on each
request; the host does not require or add a dedicated callback route for old or new plugins. This
repository's verified scope is the host entry/relay/fake-provider simulation (tests use a recording
mock Provider, not a real plugin, Hindsight, Codex/DSH CLI or Electron); live plugin-side handler
wiring, real Hindsight, real Codex/DSH terminals and desktop interop remain user-led integration.

Standard MCP discovery and calls are generic: the host relay forwards `tools/list` and
`tools/call` for any tool the Provider declares in `toolOperations`, without hardcoding plugin or
vendor tool names. For example, the S08 contract/fixture tests declare the five tools
`experience.list`, `experience.decide`, `experience.promote`, `experience.getMode` and
`experience.setMode`; `tools/list` returns them and `tools/call` forwards business arguments
(`documentId`, `decision`, `mode`, etc.) to the loopback endpoint. The plugin announces its shape
through `getSessionMcpConfig`: `{ name?: 'memory-<providerId>', transport: 'http', url: <loopback
url>, headers: { authorization: '<provider-held credential>', ... }, toolOperations: [{ name:
'experience.list', access: 'read', scope: 'botPrivate' }, ...] }`. Never log the actual
`headers.authorization`, the host grant token or other credentials; use redacted placeholders.
The host enforces each declared `access`/`scope` against the trusted context permissions and
rejects undeclared or management tools with 403 zero-forward; it does not apply acceptance
decisions, deduplication or per-document ownership checks (those stay inside the plugin's handler,
which recognizes a trusted relay request by the host-injected `x-orca-memory-provider`,
`x-orca-memory-scope` and mirror identity headers plus its own loopback `authorization`). For
instance, a fixture-simulated human authorization that intersects to `botPrivate: 'rw',
botProject: 'none', projectShared: 'ro'` can call the four private acceptance tools but cannot call
`recall`/`write`/`experience.setMode` (scoped `botProject`) or forge identity arguments; ordinary
production humans/owners without such an authorization receive `botPrivate: 'none'` and are
refused those acceptance tools with zero forward.

Session lifecycle hooks are forwarded once per active structured session. Ending a session,
redispatching or releasing/stopping/abandoning a worker, or changing a bot's project, credentials,
memory configuration or permissions, deletes a bot, disables a provider or changes provider
configuration—including `toolOperations`—revokes affected active worker grants and aborts matching
in-flight memory calls immediately, before awaiting the provider's end hook. Terminal ingress
channel revocations happen on release, cross-Bot adoption, bot/provider revocation, explicit close,
PTY exit, host loss and respawn; closing a terminal revokes its channel before the process
disappears and old-session in-flight requests are aborted with 404. Pending terminal adoption and
invalid/revoked/expired/identity-mismatched channel grants fail with 403 or 401 respectively; old
tokens fail with 401 or 404 `This tool’s session ended. Start a new one.`. A paused or late
end-hook completion never revokes a newer dispatch or terminal-channel grant. Closed or superseded
grants never fall back to another bot or native memory. Whether automatic recall or retention runs
is decided by the plugin's
`capabilities.autoInject` / `autoRetain`, its implemented hooks and the bot's `autoInjectMode`
(`manual` disables both automatic before-turn recall and after-turn retention); active recall/write
tools remain available when automatic behavior is off, and Orca does not schedule memory reads or
writes at fixed points in a task. This batch covers structured and Orca-launched terminal
Codex/DSH workers. Shared knowledge-base management tool calls on bot/worker memory tools are
explicitly refused with 403 `Memory management operations are not available to bot or worker
memory tools.` rather than exposed; document/KB management stays on the authorized PRBot RPC and
`orca memory project` paths. Automated verification uses isolated temporary data, a fake memory
provider and simulated Codex/DSH terminal launches; live Hindsight/plugin service, real Codex/DSH
CLI, Electron interop and OpenViking integration are not verified here. DSH patch files are
temporary and removed on terminal cleanup, and channel TTL defaults to 12 hours.

### Plugin loopback MCP HTTP auth contract

`getSessionMcpConfig(ctx, auth?)` returns one `MemorySessionMcpConfig`:

| Field            | Type                                | Notes                                                                                                                        |
| ---------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `name`           | `string` optional                   | Host server name defaults to `memory-<providerId>`                                                                           |
| `transport`      | `'http' \| 'stdio'`                 | Host relay uses only `http` configs with `url`                                                                               |
| `url`            | URL string optional                 | Plugin loopback endpoint; never sent to the MCP client                                                                       |
| `headers`        | `Record<string, string>` optional   | Saved upstream headers, including the plugin's own `authorization`                                                           |
| `toolOperations` | `MemoryMcpToolOperation[]` optional | Allowlist `{ name, access: 'read' \| 'write', scope?: 'botPrivate' \| 'botProject' \| 'projectShared' \| 'sessionScratch' }` |

The plugin's loopback endpoint can require its own `headers.authorization` credential. The host
relay sends `{...upstream.headers, 'x-orca-memory-provider', ...trusted identity headers,
'x-orca-memory-scope'}`, so trusted host headers win over plugin headers, and the client never sees
the loopback URL or plugin headers. The MCP client receives the host relay URL
`/memory-mcp/<providerId>/mcp` and a host-issued grant bearer (or the
`${ORCA_MEMORY_MCP_TOKEN}` env reference for providers that use env tokens). Generate the loopback
credential separately from the host grant; the two are distinct per session.

`getSessionMcpConfig` is called again during per-request validation and the post-body pre-forward
check, and the host compares the result with the saved upstream config. Return the same `url`,
`headers`, and transport config while that grant is live; a new random value on each call fails the
grant (`provider_config_changed` / 401). Create one random loopback credential per endpoint/binding
and keep it stable until the plugin rotates it and the session resolves tools again.

Relay behavior verified with the fake loopback upstream:

- `initialize` passes through with the upstream's exact response; `notifications/initialized`
  returns the upstream's 202 empty response; `tools/list` returns the upstream tool list unchanged
  (except Antigravity's bounded `tools/list` normalization); `tools/call` streams the upstream
  response unchanged. The relay only scrubs hop-by-hop/credential response headers, maps upstream
  401 to 403 while stripping `www-authenticate`, rejects 3xx with 502, and returns 404
  `SESSION_ENDED` when a channel is revoked mid-request.
- Safe protocol methods (`initialize`, `ping`, `tools/list`, resources/prompts lists,
  `notifications/initialized`, `notifications/cancelled`) are allowed without a tool operation
  match. `tools/call` requires a matching `toolOperations` entry (or only inferred `recall`/`write`
  when `toolOperations` is omitted); `scope` requires read permission or write `rw` on that scope,
  otherwise 403 zero-forward. Management tool names and identity-bearing arguments are refused
  before forwarding.
- Client `authorization`, `cookie`, and headers colliding with saved upstream headers cannot
  override the relay's upstream headers. Forged client `x-orca-memory-*` headers return 403
  zero-forward; forged or missing client grant credentials return 401 zero-forward.
- `SessionMcpTools` keeps existing host tool servers and appends one memory relay server per
  session/provider. A plugin that serves several MCP tools multiplexes them behind that single
  loopback URL (`toolOperations` covers all five private-scope tools in the contract tests).

  Final fixed plugin commit `2e09712` validates this contract with seven ordered
  `toolOperations` — the five `experience.*` tools plus the real Hindsight tool names
  `recall` and `retain` (no `hindsight.` prefix) — while its discovered `tools/list`
  catalog is filtered by caller permissions and differs from the callable table
  (e.g. `experience.setMode` remains callable-declared but is not discovered for a Bot
  caller; upstream catalog tools outside `toolOperations` are never listed or callable).

Context shapes differ by entry: active MCP writes reach the plugin loopback with trusted
`x-orca-memory-scope` and mirror headers (`caller`, `sessionRole`, optional
`worktreeId`/`runId`/`dispatchId`); `Provider.afterTurn` receives the same resolved `ctx` for the
same session/role in-process plus `auth` (`botConfig` included); direct `Provider.write` is only
called by the native-memory migration executor with a synthetic `rpc:<botId>` chat scope (no
`caller`/`worktreeId`/`runId`/`dispatchId`) plus `auth` and `authorization`. See
`src/main/memory-providers/worker-memory-s08-mcp-contract-transport.test-cases.ts` and
`-scope.test-cases.ts` for the exact field assertions; examples here use placeholders only.

Related host files: `src/main/memory-providers/worker-memory-bindings.ts`,
`src/main/memory-providers/worker-memory-host.ts`,
`src/main/memory-providers/worker-memory-tools.ts`,
`src/main/memory-providers/memory-dispatch-identity.ts`,
`src/main/memory-providers/memory-dispatch-bindings.ts`,
`src/main/memory-providers/memory-dispatch-access.ts`,
`src/main/memory-providers/memory-dispatch-tools.ts`,
`src/main/memory-providers/memory-provider-bot-identity.ts`,
`src/main/memory-providers/memory-provider-service.ts`,
`src/main/memory-providers/memory-session-mcp-tools.ts`,
`src/main/memory-providers/memory-runtime-coordinator.ts`,
`src/main/memory-providers/memory-runtime-session-tools.ts`,
`src/main/memory-providers/memory-turn-completion.ts`,
`src/main/memory-providers/memory-upstream-config-match.ts`,
`src/main/memory-providers/memory-scope-resolution.ts`,
`src/main/memory-providers/worker-terminal-memory-channels.ts`,
`src/main/memory-providers/worker-terminal-memory-ops.ts`,
`src/main/mcp-servers/terminal/terminal-mcp-dsh-adapter.ts`,
`src/main/runtime/terminal/launch/worker-terminal-launch-memory.ts`,
`src/main/runtime/rpc/methods/memory-providers-sync-kb.ts`,
`src/main/runtime/rpc/methods/memory-providers-sync-identity.ts`,
`src/main/runtime/rpc/methods/memory-providers-dispatch.ts`,
`src/shared/rpc-contract/memory-providers-params.ts`,
`src/shared/memory-providers/memory-scope-context-schema.ts`,
`src/main/bots/tool-relay/bot-tool-relay-memory.ts` and
`src/main/bots/tool-relay/bot-tool-relay-memory-authorize.ts`.

## Stability

Plugins are in Alpha: the manifest v2 format and catalog format are stable contracts; items
listed as experimental may change. These parts are stable and change only additively:

- manifest format 2, capability names and execution profiles;
- host API 1 (`"pluginApi": 1`): method names, params, results, surfaces and error codes;
- the frame API `window.orca` (`api`, `host.call`, `host.has`, `on`, `shell.openExternal`,
  `files.saveAs`, and `document` in custom editors) and the document `version`/`content` shape;
- theme token names, and theme ids once published (users' settings store them);
- catalog format 2 (`orca-catalog.json`).

Experimental; these may still change without a new format:

- the `agent.status.changed` payload: `paneKey` is not yet a terminal id `terminal.sendText`
  accepts;
- the worker process model: Node version, lifecycle and the channel to Orca. Only
  `activate(orca)` and `orca.api`, `orca.host`, `orca.commands`, `orca.events` and `orca.log` are
  promised,
  and workers may be stopped at any time;
- language-pack keys, which change when Orca's source moves or its English copy changes; packs
  get best-effort coverage per release;
- `pnpm validate:plugin` output; only its exit codes (`0` valid, `1` invalid, `2` usage, see
  [Validate](#3-validate)) are stable;
- `settings:own`, which stores untyped values until plugins can declare settings;
- manifest format 1, which is deprecated. Catalogs need format 2.

Data folders, `orca-plugin-image://` URLs, tab keys and the `pluginRoot` a worker receives are
internal.
