/**
 * Shared lifecycle v2 authority for the active CLI session.
 *
 * Hooks (session wire, admission, queue, send, ask-user) must publish through
 * this single accessor so the session has exactly one ordered seq stream.
 * Starting the same session again returns the same authority and replaces the
 * transport sink, so a reconnect never restarts the stream. Starting a
 * different session id first ends the previous stream (open turns complete as
 * cancelled, then session_ended), then creates a new authority with its own
 * seq stream.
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
  sinkUnsubscribe: (() => void) | null
}

let active: ActiveSession | null = null

export function startLifecycleV2Session(
  sessionId: string,
  options: LifecycleV2SessionOptions = {},
): LifecycleV2Authority {
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new Error('lifecycle v2 session requires a non-empty sessionId')
  }
  if (active?.sessionId === sessionId) {
    // Same session: keep the authority and seq stream, swap the transport sink.
    if (options.sink) {
      active.sinkUnsubscribe?.()
      active.sinkUnsubscribe = active.authority.subscribe(options.sink)
    }
    return active.authority
  }
  if (active) {
    // A new session id replaces the old one; end the old stream first so its
    // subscribers get cancelled turns and a terminal session_ended.
    active.authority.publish({
      type: 'session_ended',
      reason: 'session_switched',
    })
    active.sinkUnsubscribe?.()
    active = null
  }
  const authority = createLifecycleV2Authority({
    sessionId,
    now: options.now,
  })
  const sinkUnsubscribe = options.sink
    ? authority.subscribe(options.sink)
    : null
  active = { sessionId, authority, sinkUnsubscribe }
  return authority
}

export function currentLifecycleV2Session(): {
  sessionId: string
  authority: LifecycleV2Authority
} | null {
  return active
    ? { sessionId: active.sessionId, authority: active.authority }
    : null
}

/** Publishes a fact to the active session; false when no session is active. */
export function publishLifecycleV2(draft: LifecycleV2Draft): boolean {
  return active?.authority.publish(draft) ?? false
}

/**
 * Ends the active session: open turns complete as cancelled, then ended.
 * An authority that never started is discarded without emitting anything.
 */
export function endLifecycleV2Session(reason?: string): boolean {
  const current = active
  if (!current) return false
  const published = current.authority.publish(
    reason === undefined
      ? { type: 'session_ended' }
      : { type: 'session_ended', reason },
  )
  if (current.authority.isEnded() || !current.authority.hasStarted()) {
    current.sinkUnsubscribe?.()
    active = null
  }
  return published
}

/**
 * Returns null until the session has started (session_started published);
 * a snapshot before that would carry no valid session id.
 */
export function subscribeLifecycleV2WithSnapshot(
  listener: LifecycleV2Listener,
): LifecycleV2Snapshot | null {
  if (!active || !active.authority.hasStarted()) return null
  return active.authority.subscribeWithSnapshot(listener)
}

/** Test seam: forget the active session without emitting anything. */
export function resetLifecycleV2SessionForTests(): void {
  active?.sinkUnsubscribe?.()
  active = null
}
