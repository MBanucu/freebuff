/**
 * Shared lifecycle v2 authority for the active CLI session.
 *
 * Hooks (session wire, admission, queue, send, ask-user) must publish through
 * this single accessor so the session has exactly one ordered seq stream.
 * Starting the same session again returns the same authority, so a transport
 * reconnect never restarts the stream; a different session id creates a new
 * authority with its own seq stream.
 */

import {
  createLifecycleV2Authority,
  type LifecycleV2Authority,
  type LifecycleV2Draft,
  type LifecycleV2Listener,
} from './v2-authority'
import type { LifecycleV2Snapshot } from './v2'

export interface LifecycleV2SessionOptions {
  sink?: LifecycleV2Listener
  now?: () => number
}

interface ActiveSession {
  sessionId: string
  authority: LifecycleV2Authority
}

let active: ActiveSession | null = null

export function startLifecycleV2Session(
  sessionId: string,
  options: LifecycleV2SessionOptions = {},
): LifecycleV2Authority {
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new Error('lifecycle v2 session requires a non-empty sessionId')
  }
  if (active?.sessionId === sessionId) return active.authority
  const authority = createLifecycleV2Authority({
    sessionId,
    sink: options.sink,
    now: options.now,
  })
  active = { sessionId, authority }
  return authority
}

export function currentLifecycleV2Session(): ActiveSession | null {
  return active
}

/** Publishes a fact to the active session; false when no session is active. */
export function publishLifecycleV2(draft: LifecycleV2Draft): boolean {
  return active?.authority.publish(draft) ?? false
}

/** Ends the active session: open turns complete as cancelled, then ended. */
export function endLifecycleV2Session(reason?: string): boolean {
  const current = active
  if (!current) return false
  const published = current.authority.publish(
    reason === undefined
      ? { type: 'session_ended' }
      : { type: 'session_ended', reason },
  )
  if (current.authority.isEnded()) active = null
  return published
}

export function subscribeLifecycleV2WithSnapshot(
  listener: LifecycleV2Listener,
): LifecycleV2Snapshot | null {
  return active?.authority.subscribeWithSnapshot(listener) ?? null
}

/** Test seam: forget the active session without emitting anything. */
export function resetLifecycleV2SessionForTests(): void {
  active = null
}
