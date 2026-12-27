/**
 * Guarded prompt/turn emit points for lifecycle v2.
 *
 * Tracks accepted and queued turn ids per active authority so normal flow
 * publishes `prompt_accepted` exactly once per turnId (requeue keeps the id)
 * and `prompt_queued` at most once while the prompt is actually waiting.
 * Dropping a queued row completes its turn as `cancelled` while it never
 * started.
 */

import { currentLifecycleV2Session, publishLifecycleV2 } from './v2-session'
import type { LifecycleV2Authority } from './v2-authority'

let trackedAuthority: LifecycleV2Authority | null = null
let accepted = new Set<string>()
let queued = new Set<string>()
let completed = new Set<string>()

function syncAuthority(): boolean {
  const authority = currentLifecycleV2Session()?.authority ?? null
  if (authority !== trackedAuthority) {
    trackedAuthority = authority
    accepted = new Set()
    queued = new Set()
    completed = new Set()
  }
  return authority !== null
}

/** Emits prompt_accepted once per accepted turn id. */
export function publishPromptAccepted(turnId: string): boolean {
  if (!turnId || !syncAuthority() || accepted.has(turnId)) return false
  const published = publishLifecycleV2({ type: 'prompt_accepted', turnId })
  if (published) accepted.add(turnId)
  return published
}

/**
 * Emits prompt_queued when the prompt actually waits. If acceptance could not
 * be emitted earlier (no ready session yet), it is emitted first.
 */
export function publishPromptQueued(turnId: string): boolean {
  if (
    !turnId ||
    !syncAuthority() ||
    completed.has(turnId) ||
    queued.has(turnId)
  ) {
    return false
  }
  if (!accepted.has(turnId) && !publishPromptAccepted(turnId)) return false
  const published = publishLifecycleV2({ type: 'prompt_queued', turnId })
  if (published) queued.add(turnId)
  return published
}

/** Cancels an accepted queued turn that is dropped before it starts. */
export function publishQueuedTurnCancelled(turnId: string): boolean {
  if (
    !turnId ||
    !syncAuthority() ||
    !accepted.has(turnId) ||
    completed.has(turnId)
  ) {
    return false
  }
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
  completed = new Set()
}
