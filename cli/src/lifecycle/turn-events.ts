/**
 * Guarded prompt/turn emit points for lifecycle v2.
 *
 * Tracks accepted, queued, started and completed turn ids per active authority
 * so normal flow publishes `prompt_accepted` exactly once per turnId (requeue
 * keeps the id), `prompt_queued` at most once while the prompt actually waits,
 * and dropping a queued row completes its turn as `cancelled` while it never
 * started. A wait observed while the session is not ready yet is kept as a
 * pending marker and flushed (accepted, then queued) before the turn starts.
 */

import { currentLifecycleV2Session, publishLifecycleV2 } from './v2-session'
import type { LifecycleV2Authority } from './v2-authority'

let trackedAuthority: LifecycleV2Authority | null = null
let accepted = new Set<string>()
let queued = new Set<string>()
let started = new Set<string>()
let completed = new Set<string>()
let blocked = new Set<string>()
let activeTurnId: string | undefined
// Turn ids whose wait was observed before the session could publish it.
// These are not yet accepted on any stream.
let pendingQueued = new Set<string>()

function syncAuthority(): boolean {
  const authority = currentLifecycleV2Session()?.authority ?? null
  if (authority !== trackedAuthority) {
    // Preserve pending waits that were never accepted on the previous stream;
    // drop any that were already accepted there.
    const carried = new Set(
      [...pendingQueued].filter((turnId) => !accepted.has(turnId)),
    )
    trackedAuthority = authority
    accepted = new Set()
    queued = new Set()
    started = new Set()
    completed = new Set()
    blocked = new Set()
    activeTurnId = undefined
    pendingQueued = carried
  }
  return authority !== null
}

/** Emits prompt_accepted once per accepted turn id. */
export function publishPromptAccepted(turnId: string): boolean {
  if (
    !turnId ||
    !syncAuthority() ||
    accepted.has(turnId) ||
    started.has(turnId) ||
    completed.has(turnId)
  ) {
    return false
  }
  const published = publishLifecycleV2({ type: 'prompt_accepted', turnId })
  if (published) accepted.add(turnId)
  return published
}

/**
 * Emits prompt_queued when the prompt actually waits. If acceptance could not
 * be emitted earlier (session not ready), it is emitted first. When the session
 * still cannot publish, the wait is remembered as a pending marker.
 */
export function publishPromptQueued(turnId: string): boolean {
  if (!turnId) return false
  // Sync first so checks never read sets from a previous session's stream.
  const hasSession = syncAuthority()
  if (completed.has(turnId) || started.has(turnId) || queued.has(turnId)) {
    return false
  }
  if (!hasSession) {
    pendingQueued.add(turnId)
    return false
  }
  if (!accepted.has(turnId)) {
    if (!publishPromptAccepted(turnId)) {
      pendingQueued.add(turnId)
      return false
    }
  }
  const published = publishLifecycleV2({ type: 'prompt_queued', turnId })
  if (published) {
    queued.add(turnId)
    pendingQueued.delete(turnId)
  }
  return published
}

/**
 * Flushes waits observed before the session was ready. Must run before a turn
 * starts so the stream shows accepted, queued, then started.
 */
export function flushPendingPromptQueued(): boolean {
  if (pendingQueued.size === 0 || !syncAuthority()) return false
  let anyPublished = false
  for (const turnId of [...pendingQueued]) {
    if (completed.has(turnId) || started.has(turnId) || queued.has(turnId)) {
      pendingQueued.delete(turnId)
      continue
    }
    if (publishPromptQueued(turnId)) anyPublished = true
  }
  return anyPublished
}

/** Marks a turn as started; flushes any pending queued wait first. */
export function publishTurnStarted(turnId: string): boolean {
  if (
    !turnId ||
    !syncAuthority() ||
    started.has(turnId) ||
    completed.has(turnId)
  ) {
    return false
  }
  flushPendingPromptQueued()
  if (!accepted.has(turnId) && !publishPromptAccepted(turnId)) return false
  const published = publishLifecycleV2({ type: 'turn_started', turnId })
  if (published) {
    started.add(turnId)
    activeTurnId = turnId
    queued.delete(turnId)
    pendingQueued.delete(turnId)
  }
  return published
}

/** The turn currently running, when one has been started on this stream. */
export function currentActiveTurnId(): string | undefined {
  syncAuthority()
  return activeTurnId
}

/** Marks the active started turn as blocked (for example on ask_user). */
export function publishTurnBlocked(
  turnId: string,
  kind: 'question' | 'permission' | 'auth',
): boolean {
  if (!turnId || !syncAuthority()) return false
  if (!started.has(turnId) || completed.has(turnId)) return false
  const published = publishLifecycleV2({ type: 'turn_blocked', turnId, kind })
  if (published) blocked.add(turnId)
  return published
}

/** Clears a blocked turn once the blocking surface resolves. */
export function publishTurnResumed(turnId: string): boolean {
  if (!turnId || !syncAuthority()) return false
  const published = publishLifecycleV2({ type: 'turn_resumed', turnId })
  if (published) blocked.delete(turnId)
  return published
}

export type TurnCompletionOutcome = 'done' | 'error' | 'cancelled'

/**
 * Completes a started turn as done or error, or cancels an accepted turn that
 * never started. Done and error require a started turn.
 */
export function publishTurnCompleted(
  turnId: string,
  outcome: TurnCompletionOutcome,
): boolean {
  if (!turnId) return false
  const hasSession = syncAuthority()
  if (completed.has(turnId)) return false
  if (outcome !== 'cancelled' && !started.has(turnId)) return false
  if (outcome === 'done' && blocked.has(turnId)) return false
  if (!hasSession || !accepted.has(turnId)) {
    // A cancelled prompt that waited before readiness was never accepted:
    // discard its pending marker even when no authority is active.
    if (outcome === 'cancelled') pendingQueued.delete(turnId)
    return false
  }
  const published = publishLifecycleV2({
    type: 'turn_completed',
    turnId,
    outcome,
  })
  if (published) {
    completed.add(turnId)
    blocked.delete(turnId)
    if (activeTurnId === turnId) activeTurnId = undefined
    queued.delete(turnId)
    pendingQueued.delete(turnId)
  }
  return published
}

/**
 * Completes a successful turn. If a stale question block is still open when
 * the run finishes, it resumes the turn first so the outcome stays done
 * instead of falling back to error.
 */
export function publishTurnCompletedDone(turnId: string): boolean {
  if (!turnId || !syncAuthority()) return false
  if (blocked.has(turnId)) {
    const resumed = publishLifecycleV2({ type: 'turn_resumed', turnId })
    if (!resumed) return false
    blocked.delete(turnId)
  }
  return publishTurnCompleted(turnId, 'done')
}

/**
 * Cancels an accepted queued turn that is dropped before it starts. Refuses
 * to cancel a started turn; discards a pending marker that was never accepted.
 */
export function publishQueuedTurnCancelled(turnId: string): boolean {
  if (!turnId) return false
  // Sync first so checks never read sets from a previous session's stream.
  const hasSession = syncAuthority()
  if (completed.has(turnId) || started.has(turnId)) return false
  if (pendingQueued.has(turnId) && !accepted.has(turnId)) {
    pendingQueued.delete(turnId)
    return false
  }
  if (!hasSession || !accepted.has(turnId)) {
    pendingQueued.delete(turnId)
    return false
  }
  pendingQueued.delete(turnId)
  const published = publishLifecycleV2({
    type: 'turn_completed',
    turnId,
    outcome: 'cancelled',
  })
  if (published) {
    completed.add(turnId)
    queued.delete(turnId)
  }
  return published
}

/** Test seam: forget tracked turn ids without touching the session. */
export function resetTurnEventTrackingForTests(): void {
  trackedAuthority = null
  accepted = new Set()
  queued = new Set()
  started = new Set()
  completed = new Set()
  blocked = new Set()
  activeTurnId = undefined
  pendingQueued = new Set()
}
