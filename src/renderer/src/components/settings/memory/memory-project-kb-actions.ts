import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  MemoryProviderPrBotProject,
  SharedKnowledgeProjectKbInfo
} from '../../../../../shared/memory-providers'
import {
  listMemoryPrBots,
  listMemoryProjectKbs,
  syncMemoryProjectKb
} from '@/runtime/memory-providers/memory-providers-client'

export async function fetchProjectKbs(
  target: RuntimeClientTarget,
  providerId: string
): Promise<{ ok: true; kbs: SharedKnowledgeProjectKbInfo[] } | { ok: false; error: string }> {
  try {
    const response = await listMemoryProjectKbs(target, { providerId })
    return { ok: true, kbs: response.kbs }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function fetchPrBots(
  target: RuntimeClientTarget
): Promise<{ ok: true; projects: MemoryProviderPrBotProject[] } | { ok: false; error: string }> {
  try {
    const response = await listMemoryPrBots(target)
    return { ok: true, projects: response.projects }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export async function runProjectKbSync(
  target: RuntimeClientTarget,
  params: { providerId: string; directory: string; projectName: string; projectKey?: string }
): Promise<
  { ok: true; res: Awaited<ReturnType<typeof syncMemoryProjectKb>> } | { ok: false; error: string }
> {
  try {
    const res = await syncMemoryProjectKb(target, params)
    return { ok: true, res }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
