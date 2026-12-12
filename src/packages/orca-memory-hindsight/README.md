# `orca-memory-hindsight`

Benchmark external memory provider plugin for Orca backed by **Hindsight** (Memory Bank + Linked Knowledge Bank + Managed Pages).

## Three-Layer Scope Architecture (`describeScopes`)

1. **L1+L2 Merged Memory Bank (`rw`)**: `Bank: orca::bot::<botId>`
   - Separates private bot memory (`tags: ["scope:private"]`) from project memory (`tags: ["project:<projectKey>"]`) using `observation_scopes: "per_tag"`, avoiding double `reflect` latency.
2. **L3 Project Shared (`ro`, Native Link)**: `Knowledge Bank: kb::proj::<projectKey>`
   - Natively linked read-only via `PATCH /v1/default/banks/{bank_id}/config` (`knowledge_banks`), so a single `reflect` queries both bot memory and authoritative project docs without write contamination.
3. **L4 Session Staging (`local`)**: Orca local turn buffer
   - Stages turn deltas locally and flushes incrementally via `POST /v1/default/banks/{bank_id}/memories` without creating fragmented per-session banks.

## Verified Hindsight 1.3.1 HTTP API Surface

- Capability discovery: `GET /health`, `GET /v1/version` (`features.knowledge_banks`, `features.bank_config_api`)
- Memory Bank:
  - `PUT /v1/default/banks/{bank_id}`
  - `GET` / `PATCH /v1/default/banks/{bank_id}/config`
  - `POST /v1/default/banks/{bank_id}/memories` (async retain, `observation_scopes`, `update_mode`)
  - `POST /v1/default/banks/{bank_id}/memories/recall`
  - `POST /v1/default/banks/{bank_id}/reflect`
  - `GET /v1/default/banks/{bank_id}/documents`, `DELETE /v1/default/banks/{bank_id}/documents/{document_id}`
  - `GET /v1/default/banks/{bank_id}/pages/tree`, `/pages/search`, `/pages/{page_id}` (with `/knowledge-base/*` fallback for older servers)
- Knowledge Bank:
  - `POST /v1/default/knowledge-banks`, `GET /v1/default/knowledge-banks/{bank_id}`
  - `POST /v1/default/knowledge-banks/{bank_id}/ingest`, `GET /v1/default/knowledge-banks/{bank_id}/documents`
