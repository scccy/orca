import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { revealCreatedTerminal } from './terminal-create-reveal'
import {
  type resolveTerminalLaunchResult,
  recordTerminalLaunchMetadata,
  terminalLaunchPublicFacts
} from './terminal-launch-result'
import { recordPtySurface } from '../surface/pty-recorded-surface-topology'
import { seedPtyLaunchTitle } from './pty-launch-title'
import { OrcaRuntimeWithTerminalCreateDeduplication } from './terminal-create-deduplication'
import type { TerminalCreateOptions } from './terminal-create-options'
import type { WorkerTerminalMemoryLaunch } from './worker-terminal-launch-memory'

type SpawnResult = Awaited<ReturnType<NonNullable<RuntimePtyController['spawn']>>>
type Launch = ReturnType<typeof resolveTerminalLaunchResult>
type Presentation = Parameters<typeof revealCreatedTerminal>[0]['presentation']

export abstract class OrcaRuntimeWithTerminalCreateFinalize extends OrcaRuntimeWithTerminalCreateDeduplication {
  protected async finalizeCreatedTerminal(input: {
    workspace: TerminalWorkspaceLaunchScope
    list: string
    preAllocatedHandle: string
    launchOpts: TerminalCreateOptions
    opts: TerminalCreateOptions
    result: SpawnResult
    launch: Launch
    savedStartupCwd: string
    launchTitleAt: { sequence: number; epochMs: number }
    presentation: Presentation
    workerMemoryLaunch?: WorkerTerminalMemoryLaunch
    workerMemoryGapReason?: string
    tabId: string
    leafId: string
    paneKey: string
  }): Promise<RuntimeTerminalCreate> {
    const {
      workspace,
      list,
      launchOpts,
      opts,
      result,
      launch,
      savedStartupCwd,
      launchTitleAt,
      presentation,
      workerMemoryLaunch,
      workerMemoryGapReason
    } = input
    let { preAllocatedHandle, tabId, leafId, paneKey } = input
    if (launch.surface) {
      ;({ terminalHandle: preAllocatedHandle, tabId, leafId } = launch.surface)
      paneKey = makePaneKey(tabId, leafId)
    }
    this.assertCreatedPtyRegistrationAllowed(result)
    // Provider reattachment still needs this runtime's handle and workspace binding.
    if (!result.stablePaneOwner) {
      this.registerPreAllocatedHandleForPty(result.id, preAllocatedHandle)
      if (result.wslDistro) {
        this.preparePtyExecutionContext(result.id, result.wslDistro)
      }
      this.registerPty(result.id, list, workspace.connectionId, {
        tabId,
        leafId,
        terminalHandle: preAllocatedHandle,
        ...(result.incarnationId ? { incarnationId: result.incarnationId } : {})
      })
    }
    const pty = this.getOrCreatePtyWorktreeRecord(result.id)
    if (pty) {
      pty.runtimeSessionOwned = true
      const id = this.terminalIdentity
      const launched = recordTerminalLaunchMetadata(pty, result, launch, launchOpts.command, id)
      if (!launch.adoptedStablePane) {
        seedPtyLaunchTitle(pty, launch.effectiveTitle, launchTitleAt, (title, at) =>
          this.setPtyManagementTitleFromObservedTitle(pty, title, at)
        )
        this.rememberSavedTerminalLaunchResult(result.id, result)
      }
      this.watchLaunchedAgent(pty, launched)
      recordPtySurface(id, pty)
    }
    const handle = pty ? this.issuePtyHandle(pty) : preAllocatedHandle
    if (workerMemoryLaunch && !launch.adoptedStablePane) {
      this.memoryProviders.activateWorkerTerminalMemoryChannel(preAllocatedHandle, handle)
    }
    const executionHostMetadata = this.getPtyExecutionHostMetadata(result.id)
    const launchIncarnationId = result.incarnationId ?? executionHostMetadata.incarnationId
    if (pty && !launch.adoptedStablePane && launchOpts.deferMobileSessionPublish !== true) {
      this.publishPtyBackedMobileSessionTerminal(list, pty, {
        tabId,
        leafId,
        title: launch.effectiveTitle ?? null,
        activate: presentation === 'focused',
        selectIfNoActiveTab: presentation !== 'background',
        ...(launch.effectiveViewMode ? { viewMode: launch.effectiveViewMode } : {}),
        ...(savedStartupCwd !== workspace.path ? { startupCwd: savedStartupCwd } : {})
      })
    }
    const { surface, warning } = await revealCreatedTerminal({
      notifier: this.windowNotifierFor(list),
      workspace,
      ptyId: result.id,
      handle,
      cwd: savedStartupCwd,
      launchOpts: {
        ...launchOpts,
        title: launch.effectiveTitle?.trim() || pty?.title || undefined,
        launchAgent: pty?.launchAgent ?? undefined,
        viewMode: launch.effectiveViewMode
      },
      effectiveLaunchConfig: pty?.launchConfig ?? undefined,
      launchToken: pty?.launchToken ?? undefined,
      adoptedStablePane: launch.adoptedStablePane,
      presentation,
      opts,
      tabId,
      leafId
    })
    const terminal: RuntimeTerminalCreate = {
      ...terminalLaunchPublicFacts(result, launch.adoptedStablePane, pty),
      ...executionHostMetadata,
      handle,
      ...(launchIncarnationId ? { incarnationId: launchIncarnationId } : {}),
      savedStartupCwd,
      tabId,
      paneKey,
      ptyId: result.id,
      worktreeId: workspace.id,
      title: launch.effectiveTitle?.trim() || pty?.title || null,
      surface,
      ...(result.startupCwdFallback ? { startupCwdFallback: result.startupCwdFallback } : {}),
      ...(warning || workerMemoryGapReason
        ? {
            warning:
              warning ??
              `Memory tools unavailable for this worker terminal: ${workerMemoryGapReason}`
          }
        : {})
    }
    return this.deliverTerminalStartupFollowup(terminal, launchOpts, launch.adoptedStablePane)
  }

  protected async cleanupFailedWorkerMemoryLaunch(sessionId: string): Promise<void> {
    this.memoryProviders.revokeWorkerTerminalMemoryChannelBySession(
      sessionId,
      'terminal_start_failed'
    )
    await this.memoryProviders
      .releaseWorkerMemorySession(sessionId, { reason: 'terminal_start_failed' })
      .catch(() => {})
  }
}
