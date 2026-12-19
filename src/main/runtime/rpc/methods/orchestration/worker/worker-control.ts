import { notShared } from '../../../core'
import { cancelWorkerStartWait } from './start/readiness/worker-start-waits'
import { exposeDispatchContext } from './observation/dispatch-context-exposure'
import { contextOnlyAbandonWarning } from '../../../../orchestration/workers/lifecycle/context-only-dispatch-release'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import {
  exposeObservation,
  exposeWorker,
  inspectWorkerTerminal,
  projectFleetWorker,
  showContextOnlyWorker
} from './observation/worker-observation'
import { resolvePinnedFederatedServer } from '../../../../orchestration/legacy-remote-home/pinned-federated-server'
import { releaseStructuredWorkerSession } from '../structured-workers/orchestration-structured-worker-session'
import { readLocalWorkerOutput } from './worker-control-local-output'
import { sessionIdFromStructuredWorkerIncarnation } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { projectWorkerShowCustody } from './observation/worker-show-custody'
import { liveWorkerTerminalAutoReleaseAt } from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { failedWorkerStartHasOutput } from '../../../../orchestration/workers/turn-stops/failed-worker-start-report'
import { readFederatedWorkerOutput } from '../../../../orchestration/legacy-remote-home/federated-worker-read'
import { showFederatedWorker } from '../../../../orchestration/legacy-remote-home/federated-worker-show'
import { settleRestartCutStart } from '../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import {
  WorkerDispatchParams,
  WorkerReadParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-control-params'

export const ORCHESTRATION_WORKER_CONTROL_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerShow',
    access: { kind: 'reads', targets: { dispatch: 'dispatch' } },
    ...notShared('workspace'),
    params: WorkerDispatchParams,
    handler: async (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      const dispatch = db.getDispatchContextById(params.dispatch)
      let worker = db.getWorkerDispatch(params.dispatch)
      if (!dispatch) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Worker Dispatch ${params.dispatch} was not found.`
        )
      }
      const federated = db.getFederatedDispatch(params.dispatch)
      if (federated) {
        return showFederatedWorker({
          runtime,
          db,
          dispatchId: params.dispatch,
          dispatch,
          federated
        })
      }
      if (!worker) {
        return showContextOnlyWorker(runtime, db, dispatch)
      }
      if (worker.state === 'starting') {
        worker = settleRestartCutStart(db, params.dispatch, runtime) ?? worker
      } else if (
        worker.state === 'stopping' &&
        worker.runtime_epoch &&
        worker.runtime_epoch !== runtime.getRuntimeId()
      ) {
        worker = db.markWorkerStopUnknown(
          params.dispatch,
          'The runtime restarted before worker-stop reached a terminal receipt.'
        )
      }
      const observation = await inspectWorkerTerminal(runtime, db, params.dispatch)
      const resource = db.getWorkerTerminalResourceByOwner(params.dispatch)
      return {
        dispatch: exposeDispatchContext(dispatch),
        worker: exposeWorker(worker),
        ...projectWorkerShowCustody(runtime, db, params.dispatch, resource),
        terminal: observation.exact ? observation.terminal : null,
        observation: exposeObservation(observation),
        autoReleaseAt: liveWorkerTerminalAutoReleaseAt(resource),
        coordinatedFrom: db.getPeerRun(dispatch.run_id)?.home_label ?? null
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerRead',
    access: { kind: 'reads', targets: { dispatch: 'dispatch' } },
    ...notShared('workspace'),
    params: WorkerReadParams,
    handler: async (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      const dispatch = db.getDispatchContextById(params.dispatch)
      const worker = db.getWorkerDispatch(params.dispatch)
      // A start that never ran in a terminal has only its failure, on any host.
      if (worker?.state === 'failed' && !failedWorkerStartHasOutput(db, worker, dispatch)) {
        throw new OrchestrationError(
          'worker_never_started',
          `Worker Dispatch ${params.dispatch} never started: ${worker.last_error ?? 'its start failed'}`
        )
      }
      const federated = db.getFederatedDispatch(params.dispatch)
      if (federated) {
        const server = await resolvePinnedFederatedServer(runtime, federated)
        return readFederatedWorkerOutput({
          runtime,
          db,
          server,
          federated,
          dispatchId: params.dispatch,
          source: params.source,
          cursor: params.cursor,
          limit: params.limit
        })
      }
      if (!dispatch) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Dispatch ${params.dispatch} was not found.`
        )
      }
      // Two verdicts: status.liveness is the output source's, the projection is the agent's.
      const output = await readLocalWorkerOutput(runtime, params, dispatch, worker)
      return { ...output, projection: projectFleetWorker(runtime, db, params.dispatch) }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerAbandon',
    access: { kind: 'writes', targets: { dispatch: 'dispatch' } },
    ...notShared('workspace'),
    params: WorkerDispatchParams,
    handler: async (
      params,
      { runtime, orchestrationCaller, orchestrationCompatibilityEvidence }
    ) => {
      const db = runtime.getOrchestrationDb()
      // Session identity wins; a terminal-only caller is identified by its launch evidence and pane.
      const caller = orchestrationCaller
        ? { handle: orchestrationCaller.address, paneKey: orchestrationCaller.paneKey }
        : orchestrationCompatibilityEvidence?.terminalHandle
          ? {
              handle: orchestrationCompatibilityEvidence.terminalHandle,
              paneKey:
                runtime.getTerminalPaneKey(orchestrationCompatibilityEvidence.terminalHandle) ??
                orchestrationCompatibilityEvidence.paneKey
            }
          : null
      if (
        caller &&
        db.isDispatchMessageSender({
          dispatchId: params.dispatch,
          handle: caller.handle,
          paneKey: caller.paneKey
        })
      ) {
        throw new OrchestrationError(
          'invalid_argument',
          `You cannot abandon Dispatch ${params.dispatch} while you are working it. Report to its coordinator instead. No effects were applied.`,
          { effectsApplied: false, dispatchId: params.dispatch }
        )
      }
      const abandoned = db.abandonWorkerDispatch(
        params.dispatch,
        runtime.getRuntimeId(),
        // Why: only a session caller is verified; terminal env could name anyone.
        orchestrationCaller?.address
      )
      cancelWorkerStartWait(params.dispatch)
      // Mail still queued as cards for the abandoned Dispatch must not run.
      runtime.withdrawStaleChatMail([`dispatch:${params.dispatch}`])
      if (abandoned.disposition === 'context_only') {
        if (!abandoned.alreadySettled) {
          runtime.notifyMessageArrived(`dispatch:${params.dispatch}`, 'status')
        }
        return {
          dispatchId: params.dispatch,
          state: abandoned.state,
          alreadySettled: abandoned.alreadySettled,
          stale: !abandoned.releasedCurrentTask,
          processAction: 'none',
          warning: contextOnlyAbandonWarning(abandoned),
          residualResources: []
        }
      }
      const worker = abandoned.worker
      if (abandoned.disposition === 'abandoned') {
        // Only the worker's own Dispatch settles the worker; a side task's parked mail stays.
        await releaseStructuredWorkerSession(
          sessionIdFromStructuredWorkerIncarnation(
            db.getDispatchContextById(params.dispatch)?.process_incarnation
          ),
          runtime
        )
        await runtime.memoryProviders?.releaseWorkerMemoryDispatch?.(params.dispatch, 'abandoned')
        runtime.notifyMessageArrived(`dispatch:${params.dispatch}`, 'status')
      }
      return {
        dispatchId: params.dispatch,
        state: worker.state,
        alreadySettled: abandoned.disposition !== 'abandoned',
        // Kept for --json readers: this attempt was no longer current, as main reported it.
        stale: abandoned.superseded || abandoned.disposition === 'already_settled',
        processAction: 'none',
        warning:
          abandoned.disposition === 'abandoned'
            ? 'Possibly-live resources were retained; no process was stopped or deleted.'
            : `The worker was already ${worker.state}; its terminal was left open and no process changed.`,
        residualResources: JSON.parse(worker.residual_resources) as unknown[]
      }
    }
  })
]
