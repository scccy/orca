import type { SettingsSearchEntry } from '../search/settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywordTranslator } from '../search/settings-search-keywords'

export function getMemoryPaneSearchEntries(t: Translate = translate): SettingsSearchEntry[] {
  const translateSearchKeyword = searchKeywordTranslator(t)
  return [
    {
      title: t('settings.memory.title', 'Memory'),
      description: t(
        'settings.memory.description',
        'Manage external memory plugins, shared project knowledge bases, and per-bot memory settings.'
      ),
      keywords: [
        ...translateSearchKeyword('settings.memory.search.memory', 'memory'),
        ...translateSearchKeyword('settings.memory.search.externalMemory', 'external memory'),
        ...translateSearchKeyword('settings.memory.search.nativeMemory', 'native memory'),
        ...translateSearchKeyword('settings.memory.search.knowledgeBase', 'knowledge base'),
        ...translateSearchKeyword('settings.memory.search.prbot', 'PRBot project authorization'),
        ...translateSearchKeyword('settings.memory.search.documents', 'knowledge base documents'),
        ...translateSearchKeyword('settings.memory.search.plugins', 'plugins'),
        ...translateSearchKeyword('settings.memory.search.scopes', 'scopes')
      ]
    }
  ]
}
