import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function getMemorySystemsPaneSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  return [
    {
      title: t('settings.memorySystems.title', 'Memory systems'),
      description: t(
        'settings.memorySystems.description',
        'The MCP server each bot keeps its memory in. Each bot picks one.'
      )
    }
  ]
}
