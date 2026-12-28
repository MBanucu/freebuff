/**
 * Sponsored-run steering policy.
 *
 * Sponsored runs use the same steering mailbox as any other run, so a message
 * submitted mid-turn reaches the agent at its next step boundary. Operators can
 * close the mailbox again for sponsored runs with
 * `FREEBBUFF_ALLOW_SPONSORED_STEERING=0` (also `false`, `off`, or `no`) in the
 * service environment, without rebuilding the CLI.
 */

export function sponsoredSteeringEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.FREEBBUFF_ALLOW_SPONSORED_STEERING?.trim().toLowerCase()
  return raw !== '0' && raw !== 'false' && raw !== 'off' && raw !== 'no'
}

/** Whether a run should open a steering mailbox. */
export function shouldOpenSteeringMailbox(sponsored: boolean): boolean {
  return !sponsored || sponsoredSteeringEnabled()
}

/** Whether the composer should present mid-run steering for the current run. */
export function shouldSteerRun(params: {
  isStreaming: boolean
  isChainInProgress: boolean
  steeringActive: boolean
  sponsoredHoldsQueue: boolean
}): boolean {
  const active =
    params.isStreaming || params.isChainInProgress || params.steeringActive
  return (
    active && (sponsoredSteeringEnabled() || !params.sponsoredHoldsQueue)
  )
}
