import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { MemorySettingsV2Pane } from './v2/MemorySettingsV2Pane'

type MemorySettingsPaneProps = {
  target: RuntimeClientTarget
}

export function MemorySettingsPane({ target }: MemorySettingsPaneProps): React.JSX.Element {
  return <MemorySettingsV2Pane target={target} />
}
