import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { MemorySettingsV2Pane } from './MemorySettingsV2Pane'
import { LOCAL_TARGET } from './memory-v2-test-fixtures'
import type { V2FakeState } from './memory-v2-test-server'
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
const setupEn = (state: Partial<V2FakeState> = baseState()): void => setupV2(state, undefined, 'en')

export const projectsEmpty = defineFixture({
  width: 900,
  setup: () => setupEn(EMPTY_STATE),
  render: pane
})

export const projects = defineFixture({
  width: 900,
  setup: () => setupEn(),
  render: pane
})

export const projectCreate = defineFixture({
  width: 900,
  setup: () => setupEn(EMPTY_STATE),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-project-create')
    await waitFor(() => frame.ownerDocument.querySelector('[role="dialog"]'))
  },
  render: pane
})

export const projectBanksStaged = defineFixture({
  width: 900,
  setup: () => setupEn(),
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
  setup: () => setupEn(),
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
  setup: () => setupEn(),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-project-manage-auth-orca-ui')
    await waitFor(() => frame.ownerDocument.querySelector('[role="dialog"]'))
  },
  render: pane
})

export const projectSync = defineFixture({
  width: 900,
  setup: () => setupEn(),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-project-sync-orca-ui')
    await waitFor(() => frame.ownerDocument.querySelector('[data-testid="v2-sync-confirm"]'))
  },
  render: pane
})

export const bots = defineFixture({
  width: 900,
  setup: () => setupEn(),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-nav-bots')
    await waitFor(() => byTestId(frame.ownerDocument, 'v2-nav-bots')?.getAttribute('aria-current'))
  },
  render: pane
})

export const plugins = defineFixture({
  width: 900,
  setup: () => setupEn(),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-nav-plugins')
    await waitFor(() => frame.ownerDocument.querySelector('[data-testid^="v2-plugin-panel-"]'))
  },
  render: pane
})

export const global = defineFixture({
  width: 900,
  setup: () => setupEn(),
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
  setup: () => setupEn(),
  interact: async (frame) => {
    await clickTestId(frame, 'v2-nav-bots')
    await clickBotRow(frame, 'Alpha')
    await waitFor(() => frame.ownerDocument.querySelector('[role="tablist"]'))
  },
  render: pane
})
