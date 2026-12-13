# orca-memory-openviking

Dependency-free ESM memory provider. The installable folder contains
`orca-plugin.json` and `worker.mjs`; no build, login shell, or runtime packages.
The local plugin id is `memory-openviking` (Orca reserves the `orca-` prefix for
the official catalog). Add the folder as a trusted development plugin, approve
it, and select the provider `openviking` for a bot. Use a distinct account per
Orca installation when bot IDs may be reused.

## Backend contract

Targets [OpenViking 435740bf](https://github.com/volcengine/OpenViking/tree/435740bffe4c27b4a76979998ab3002d1047f475/docs/en/api).
Requires API-key authentication and authenticated **/health** identity fields
([server implementation](https://github.com/volcengine/OpenViking/blob/435740bffe4c27b4a76979998ab3002d1047f475/openviking/server/routers/system.py#L51-L97)).
Use an HTTPS origin (HTTP only on loopback) and the account ID. For provisioning,
configure an account ADMIN key via Orca's secret field. Provision once per bot.
Provisioning registers a new USER; it never rotates an existing key. Existing
users can instead supply their dedicated key via the bot secret field. Root,
admin, mismatched users and alternate authentication modes are rejected for
bot data. Do not put keys in the manifest.

Let H(s) be the first 32 lowercase hex characters of SHA-256 of UTF-8 s.
Each bot owns `viking://user/orca-H(botId)/resources/orca/` with subdirectories
`private` and `projects/H(projectKey)`. Project keys come from Core.
Writes are Markdown; forget takes an exact item URI and corresponding scope.
Automatic retention writes the user and assistant messages per turn, to the
bot's project if present or otherwise to private storage. No session-scratch
uploads. Search uses `search/find` on each authorized root, L0 abstracts,
L1 overviews and, in deep mode, L2 text. Files are indexed asynchronously.

**Shared resources are opt-in.** Before enabling, an operator must set
`acl.enabled=true` (default false), prepare each
`viking://resources/orca/H(projectKey)` tree on case-sensitive storage,
and set restricted ACLs granting only read to the selected users. See
[resource ACLs](https://github.com/volcengine/OpenViking/blob/435740bffe4c27b4a76979998ab3002d1047f475/docs/en/api/12-acl.md).
Do not inherit the public root grants. The plugin checks effective read access
on the tree and returned hits, never writes to shared resources and never
retries as ADMIN. Missing, inaccessible or overprivileged trees can prevent
recall. The scope description reports potential bindings; actual read access
requires opt-in and backend authorization. The plugin does not implement Orca's
admin KB sync/link API, so `sharedKnowledgeBase` is false. Manage ingestion and
grants on the server. No direct MCP server or administrative credentials are
forwarded to agents.

## Verification

Run `node --test verify.mjs` on Node 22.12+ for the worker and local HTTP
contract test. This does not validate an actual OpenViking deployment.
Before release, provision A/B on a disposable server, write one item as A,
and verify direct B reads of A's item return HTTP 403. Grant A read on one
project tree only, verify B gets 403 and A cannot modify it, then wait for
indexing and check a deep recall of a known document against L0, L1 and L2.
Confirm A can forget its own item. Revoke A's share and check access after
the server updates its ACL index.
