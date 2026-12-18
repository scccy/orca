import type { HarnessFactory } from './worker-memory-s08-mcp-contract.test-fixture'
import { registerMcpScopeCases } from './worker-memory-s08-mcp-contract-scope.test-cases'
import { registerMcpTransportCases } from './worker-memory-s08-mcp-contract-transport.test-cases'

export function registerS08McpContractCases(harness: HarnessFactory): void {
  registerMcpTransportCases(harness)
  registerMcpScopeCases(harness)
}
