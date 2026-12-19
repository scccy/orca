import { describe, expect, it } from 'vitest'
import type { OrchestrationDbConnection } from '../runtime/orchestration/db/orchestration-db'
import Database from '../sqlite/sync-database'
import { DISPATCH_MEMORY_BINDINGS_SCHEMA_SQL } from '../runtime/orchestration/db/schema/migrate-v59'
import {
  DispatchMemoryBindings,
  type DispatchMemoryBindingRecord
} from './memory-dispatch-bindings'

function makeRecord(): DispatchMemoryBindingRecord {
  return {
    dispatchId: 'ctx-1',
    runId: 'run-1',
    botId: 'bot-1',
    worktreeId: 'repo-1::/tmp/wt',
    projectKey: 'project-key-1',
    projectName: 'Project',
    repoRoot: '/tmp/wt',
    permissions: {
      botPrivate: 'rw',
      botProject: 'rw',
      projectShared: 'ro',
      sessionScratch: 'none'
    },
    providerId: 'fake-mem',
    botConfig: { bank_id: 'bank-1', flag: true, api_key: 'secret-should-be-dropped' },
    upstream: {
      transport: 'http',
      url: 'http://127.0.0.1:43210/mcp',
      headers: { authorization: 'Bearer token' },
      name: 'fake-mem'
    }
  }
}

describe('DispatchMemoryBindings', () => {
  it('persists bindings across service restarts without keeping secret config', () => {
    const db = new Database(':memory:')
    db.exec(DISPATCH_MEMORY_BINDINGS_SCHEMA_SQL)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test SQLite instance implements db.prepare/exec used by DispatchMemoryBindings.
    const connection = { db } as unknown as OrchestrationDbConnection

    const first = new DispatchMemoryBindings(() => connection)
    first.record(makeRecord())

    const second = new DispatchMemoryBindings(() => connection)
    const loaded = second.get('ctx-1')
    expect(loaded).toEqual({
      ...makeRecord(),
      botConfig: { bank_id: 'bank-1', flag: true },
      upstream: {
        ...makeRecord().upstream,
        headers: { authorization: '<session-scoped>' }
      }
    })

    second.clear()
    expect(second.get('ctx-1')).toEqual({
      ...makeRecord(),
      botConfig: { bank_id: 'bank-1', flag: true },
      upstream: {
        ...makeRecord().upstream,
        headers: { authorization: '<session-scoped>' }
      }
    })
    db.close()
  })
})
