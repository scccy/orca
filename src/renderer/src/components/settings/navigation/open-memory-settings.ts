import { useAppStore } from '@/store/index'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Opens Settings › AI Capabilities › Memory on `hostScope` when provided. */
export function openMemorySettings(hostScope?: RuntimeClientTarget): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({
    pane: 'memory',
    repoId: null,
    ...(hostScope ? { hostScope } : {})
  })
  openSettingsPage()
}
