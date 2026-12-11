// Settings › AI capabilities › Memory systems: a bot picked at the top, then that bot's own MCP servers.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { Bot } from '../../../../../shared/bot-types'
import { useTranslate } from '@/i18n/use-translate'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { SettingsSection } from '../section-layout/SettingsSection'
import { MemorySystemsPane } from './MemorySystemsPane'

const bot = (id: string, name: string, serverId: string | null): Bot => ({
  id,
  name,
  hostId: 'local',
  folder: name.toLowerCase().replace(/\s+/g, '-'),
  folderWorkspaceId: `fw-${id}`,
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: {},
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1,
  ...(serverId ? { externalMemory: { on: true, serverId } } : {})
})

function Pane(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="settings-view-shell px-8 py-6">
      <SettingsSection
        id="memory-systems"
        title={t('settings.memorySystems.title', 'Memory systems')}
        description={t(
          'settings.memorySystems.description',
          'The MCP server each bot keeps its memory in. Each bot picks one.'
        )}
        forceVisible
      >
        <MemorySystemsPane />
      </SettingsSection>
    </div>
  )
}

function at(bots: readonly Bot[], selectServer?: string) {
  return defineFixture({
    width: 784,
    store: { settings: getDefaultSettings('/Users/test') },
    setup: () => {
      stubBots([...bots])
      // The tools read each page makes: the bot's own MCP servers, as its Tools page lists them.
      const call = window.api.runtime.call
      Reflect.set(window.api, 'runtime', {
        ...window.api.runtime,
        call: async (request: { method: string }) => {
          if (request.method !== 'bots.tools.list') {
            return call(request)
          }
          const name = selectServer ?? 'sentry'
          return {
            ok: true,
            result: {
              agent: 'claude',
              own: [{ name, detail: 'npx @sentry/mcp-server', remote: false }],
              inherited: []
            }
          }
        }
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <Pane />
      </ConfirmationDialogProvider>
    )
  })
}

/** Two bots; the first already keeps its memory in `sentry`. */
export const withServer = at(
  [bot('bot-a', 'Bot builder', 'sentry'), bot('bot-b', 'Notes keeper', null)],
  'sentry'
)
/** The same page with no server picked yet. */
export const noServer = at([bot('bot-a', 'Bot builder', null)])
