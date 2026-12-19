// Which bot changes an agent's CLI may not make; the owner's Orca and phone make them all.
import { InvalidArgumentError, type RpcContext } from '../core'
import { isAgentRpcCaller } from '../callers/rpc-caller-identity'
import { teamSharingOn } from '../../../bots/team-share/team-sharing-switch'

const SHARING_OFF = 'Sharing with teammates is not on for this Orca account.'

/** Buttons in the owner's Orca; an agent's CLI never presses them. */
export function ownerOnly(context: RpcContext, refusal: string): void {
  if (isAgentRpcCaller(context.caller)) {
    throw new InvalidArgumentError(refusal)
  }
}

/** Transport-proven local Electron window: desktop identity, no paired device, plugin or non-owner scope. */
export function isLocalDesktopOwnerCaller(context: RpcContext): boolean {
  return (
    context.caller?.kind === 'desktop' &&
    context.pairedDeviceId === undefined &&
    context.plugin === undefined &&
    context.clientKind === 'runtime' &&
    context.windowKey !== undefined &&
    (context.callerScope === undefined || context.callerScope.kind === 'owner')
  )
}

/** Local desktop owner only; never inferred from absent sessions or request fields. */
export function localDesktopOwnerOnly(context: RpcContext, refusal: string): void {
  ownerOnly(context, refusal)
  if (!isLocalDesktopOwnerCaller(context)) {
    throw new InvalidArgumentError(refusal)
  }
}

/** Refuses team-sharing RPCs while the account's team-sharing switch is off. */
export function requireTeamSharing(): void {
  if (!teamSharingOn()) {
    throw new InvalidArgumentError(SHARING_OFF)
  }
}
