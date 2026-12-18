import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useMemoryProviders } from '@/runtime/memory-providers/use-memory-providers'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getMemoryPaneSearchEntries } from './memory-search'
import { MemoryPluginsSection } from './MemoryPluginsSection'
import { MemoryMigrationSection } from './MemoryMigrationSection'
import { MemoryGlobalTakeoverSection } from './MemoryGlobalTakeoverSection'
import { MemoryProjectKbsSection } from './MemoryProjectKbsSection'
import { MemoryBotConfigSection } from './MemoryBotConfigSection'
import { MemoryPrBotsSection } from './MemoryPrBotsSection'

type MemorySettingsPaneProps = {
  target: RuntimeClientTarget
}

export function MemorySettingsPane({ target }: MemorySettingsPaneProps): React.JSX.Element {
  const t = useTranslate()
  const searchEntries = getMemoryPaneSearchEntries(t)
  const { providers, loading, error, refresh } = useMemoryProviders(target)

  return (
    <SearchableSetting
      title={searchEntries[0].title}
      description={searchEntries[0].description}
      keywords={searchEntries[0].keywords}
      forceVisible
      className="space-y-8"
    >
      <MemoryPluginsSection
        target={target}
        providers={providers}
        loading={loading}
        error={error}
        onRefresh={refresh}
      />
      <MemoryMigrationSection target={target} providers={providers} />
      <MemoryGlobalTakeoverSection target={target} />
      <MemoryProjectKbsSection target={target} providers={providers} />
      <MemoryPrBotsSection target={target} />
      <MemoryBotConfigSection target={target} />
    </SearchableSetting>
  )
}
