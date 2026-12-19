import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { MemorySettingsV2Pane } from './MemorySettingsV2Pane'
import { LOCAL_TARGET } from './memory-v2-test-fixtures'
import {
  EMPTY_STATE,
  baseState,
  clickBotRow,
  clickTestId,
  byTestId,
  setupV2,
  waitFor
} from './memory-v2-fixture-scenes'

const pane = (): React.JSX.Element => <MemorySettingsV2Pane target={LOCAL_TARGET} />

export const projectsEmpty = defineFixture({
  width: 900,
  setup: () => setupV2(EMPTY_STATE),
  render: pane
})

export const projects = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  render: pane
})

export const projectCreate = defineFixture({
  width: 900,
  setup: () => setupV2(EMPTY_STATE),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-project-create')
    await waitFor(() => frame.ownerDocument.querySelector('[role="dialog"]'))
  },
  render: pane
})

export const projectBanks = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-project-edit-orca-ui')
    await waitFor(() => frame.ownerDocument.querySelector('[role="dialog"]'))
  },
  render: pane
})

export const projectBanksStaged = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-project-edit-orca-ui')
    const checkbox = await waitFor(() =>
      frame.ownerDocument.querySelector<HTMLElement>('[role="checkbox"][aria-label="bank-beta"]')
    )
    checkbox.click()
    await waitFor(() => byTestId(frame.ownerDocument, 'v2-bank-staged-detail'))
  },
  render: pane
})

export const projectBanksUnlinkConfirm = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-project-edit-orca-ui')
    const clickBank = async (bankId: string): Promise<void> => {
      const checkbox = await waitFor(() =>
        frame.ownerDocument.querySelector<HTMLElement>(`[role="checkbox"][aria-label="${bankId}"]`)
      )
      checkbox.click()
    }
    await clickBank('bank-alpha')
    await clickBank('bank-shared')
    const save = await waitFor(() => {
      const button = byTestId(frame.ownerDocument, 'v2-bank-save') as HTMLButtonElement | null
      return button && !button.disabled ? button : null
    })
    save.click()
    await waitFor(() => byTestId(frame.ownerDocument, 'v2-bank-unlink-confirm'))
  },
  render: pane
})

export const projectManagers = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-project-manage-auth-orca-ui')
    await waitFor(() => frame.ownerDocument.querySelector('[role="dialog"]'))
  },
  render: pane
})

export const bots = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-nav-bots')
    await waitFor(() => byTestId(frame.ownerDocument, 'v2-nav-bots')?.getAttribute('aria-current'))
  },
  render: pane
})

export const botsNarrow = defineFixture({
  width: 460,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-nav-bots')
    await waitFor(() => byTestId(frame.ownerDocument, 'v2-nav-bots')?.getAttribute('aria-current'))
  },
  render: pane
})

export const projectsNarrow = defineFixture({
  width: 460,
  setup: () => setupV2(baseState()),
  render: pane
})

export const projectsEmptyNarrow = defineFixture({
  width: 460,
  setup: () => setupV2(EMPTY_STATE),
  render: pane
})

export const plugins = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-nav-plugins')
    await waitFor(() => frame.ownerDocument.querySelector('[data-testid^="v2-plugin-panel-"]'))
  },
  render: pane
})

export const global = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-nav-global')
    await waitFor(() =>
      byTestId(frame.ownerDocument, 'v2-nav-global')?.getAttribute('aria-current')
    )
  },
  render: pane
})

export const botDrawerSettings = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-nav-bots')
    await clickBotRow(frame, 'Alpha')
    await waitFor(() => frame.ownerDocument.querySelector('[role="tablist"]'))
  },
  render: pane
})

export const botDrawerCredentials = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-nav-bots')
    await clickBotRow(frame, 'Beta')
    await waitFor(() => frame.ownerDocument.querySelector('[role="tablist"]'))
    await clickTestId(frame, 'v2-drawer-tab-credentials')
    await waitFor(() => frame.ownerDocument.querySelector('[data-testid="v2-drawer-credentials"]'))
  },
  render: pane
})

export const botDrawerScopes = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-nav-bots')
    await clickBotRow(frame, 'Alpha')
    await waitFor(() => frame.ownerDocument.querySelector('[role="tablist"]'))
    await clickTestId(frame, 'v2-drawer-tab-scopes')
    await waitFor(() => frame.ownerDocument.querySelector('[data-testid="v2-drawer-scopes"]'))
  },
  render: pane
})

export const botDrawerNarrow = defineFixture({
  width: 460,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-nav-bots')
    await clickBotRow(frame, 'Alpha')
    await waitFor(() => frame.ownerDocument.querySelector('[role="tablist"]'))
  },
  render: pane
})
export const projectSync = defineFixture({
  width: 900,
  setup: () => setupV2(baseState()),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-project-sync-orca-ui')
    await waitFor(() => frame.ownerDocument.querySelector('[data-testid="v2-sync-confirm"]'))
  },
  render: pane
})
