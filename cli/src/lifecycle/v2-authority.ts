/**
 * Single ordered lifecycle v2 authority for one session.
 *
 * Layers publish domain facts here; this module owns seq/ts assignment,
 * incremental invariants and deduplication, reducer-emitted state_changed on
 * the same stream, and the snapshot for late or reconnecting subscribers.
 * It does not do I/O: pass a sink to forward finalized events.
 */

import {
  applyLifecycleV2Event,
  initialLifecycleV2Projection,
  isLifecycleV2Event,
  LIFECYCLE_SCHEMA_VERSION,
  lifecycleV2Snapshot,
  V2_ADMISSION_BLOCKER_TYPES,
  type LifecycleV2Event,
  type LifecycleV2Projection,
  type LifecycleV2Snapshot,
  type V2PaywallReason,
  type V2SessionEndReason,
  type V2SupersededReason,
  type V2TurnBlockKind,
  type V2TurnOutcome,
} from './v2'

/** Fact drafts omit the envelope fields the authority owns. */
export type LifecycleV2Draft =
  | { type: 'session_started'; cwd: string; model?: string }
  | { type: 'session_ready' }
  | { type: 'session_ended'; reason: V2SessionEndReason; status?: string }
  | { type: 'prompt_queued'; turnId: string }
  | { type: 'prompt_accepted'; turnId: string }
  | { type: 'turn_started'; turnId: string }
  | { type: 'turn_blocked'; turnId: string; kind: V2TurnBlockKind }
  | { type: 'turn_resumed'; turnId: string }
  | { type: 'turn_completed'; turnId: string; outcome: V2TurnOutcome }
  | { type: 'released_session' }
  | { type: 'session_taken_over' }
  | { type: 'hours_paywall'; reason: V2PaywallReason }
  | { type: 'session_expired' }
  | { type: 'waiting_room_required' }
  | { type: 'session_model_mismatch' }
  | { type: 'session_superseded'; reason: V2SupersededReason }
  | { type: 'waiting_room_queued' }
  | { type: 'admission_timeout' }
  | { type: 'admission_server_error' }
  | { type: 'admission_refused' }
  | { type: 'admission_failed' }
  | { type: 'admission_error'; code: string }
  | { type: 'admission_dismissed' }
  | { type: 'purchase_in_use' }

export type LifecycleV2Listener = (event: LifecycleV2Event) => void

export interface LifecycleV2AuthorityOptions {
  sessionId: string
  /** Receives every finalized event in seq order. */
  sink?: LifecycleV2Listener
  /** Clock seam for tests; defaults to Date.now. */
  now?: () => number
}

export interface LifecycleV2Authority {
  /** Publishes one fact. Returns false when ignored (invalid, duplicate, ended). */
  publish(draft: LifecycleV2Draft): boolean
  subscribe(listener: LifecycleV2Listener): () => void
  /**
   * Registers the listener and returns the snapshot in the same synchronous
   * call, so no event can slip between the snapshot and the subscription.
   * The listener receives only events after the returned snapshot's seq.
   */
  subscribeWithSnapshot(listener: LifecycleV2Listener): LifecycleV2Snapshot
  snapshot(): LifecycleV2Snapshot
  hasStarted(): boolean
  isEnded(): boolean
}

const ADMISSION_BLOCKERS = new Set<string>(V2_ADMISSION_BLOCKER_TYPES)

export function createLifecycleV2Authority(
  options: LifecycleV2AuthorityOptions,
): LifecycleV2Authority {
  const { sessionId } = options
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new Error('lifecycle v2 authority requires a non-empty sessionId')
  }
  const now = options.now ?? (() => Date.now())
  const listeners = new Set<LifecycleV2Listener>()
  if (options.sink) listeners.add(options.sink)

  let projection: LifecycleV2Projection = initialLifecycleV2Projection()
  let seq = 0
  let ended = false
  const accepted = new Set<string>()
  const queued = new Set<string>()
  const started = new Set<string>()
  const completed = new Set<string>()
  const blocked = new Set<string>()

  const deliver = (event: LifecycleV2Event): void => {
    for (const listener of listeners) {
      try {
        listener(event)
      } catch {
        // Consumer errors are non-fatal.
      }
    }
  }

  const emit = (draft: LifecycleV2Draft): LifecycleV2Event => {
    const event = {
      schema_version: LIFECYCLE_SCHEMA_VERSION,
      seq: seq + 1,
      ts: now(),
      sessionId,
      ...draft,
    } as unknown as LifecycleV2Event
    if (!isLifecycleV2Event(event)) {
      throw new Error('lifecycle v2 authority produced an invalid event')
    }
    seq += 1
    const previousState = projection.state
    projection = applyLifecycleV2Event(projection, event).projection
    deliver(event)
    if (
      event.type !== 'state_changed' &&
      event.type !== 'session_ended' &&
      projection.state !== previousState &&
      projection.state !== null
    ) {
      const stateEvent: LifecycleV2Event = {
        schema_version: LIFECYCLE_SCHEMA_VERSION,
        seq: seq + 1,
        ts: now(),
        sessionId,
        type: 'state_changed',
        state: projection.state,
      }
      seq += 1
      deliver(stateEvent)
    }
    return event
  }

  const publishFact = (draft: LifecycleV2Draft): boolean => {
    if (ended) return false
    const startedSession = projection.sessionId !== null
    if (draft.type === 'session_started') {
      // One stream is one session; a transport reconnect never restarts it.
      if (startedSession) return false
      emit(draft)
      return true
    }
    if (!startedSession) return false

    switch (draft.type) {
      case 'session_ready':
        if (projection.ready) return false
        emit(draft)
        return true
      case 'session_ended': {
        // Complete every open or queued turn before the terminal event.
        for (const turnId of [...projection.openTurnIds]) {
          if (!completed.has(turnId)) {
            completed.add(turnId)
            blocked.delete(turnId)
            emit({ type: 'turn_completed', turnId, outcome: 'cancelled' })
          }
        }
        emit(draft)
        ended = true
        return true
      }
      case 'prompt_accepted':
        if (!projection.ready || accepted.has(draft.turnId)) return false
        accepted.add(draft.turnId)
        emit(draft)
        return true
      case 'prompt_queued':
        if (
          !projection.ready ||
          !accepted.has(draft.turnId) ||
          started.has(draft.turnId) ||
          completed.has(draft.turnId) ||
          queued.has(draft.turnId)
        ) {
          return false
        }
        queued.add(draft.turnId)
        emit(draft)
        return true
      case 'turn_started':
        if (
          !projection.ready ||
          !accepted.has(draft.turnId) ||
          started.has(draft.turnId) ||
          completed.has(draft.turnId)
        ) {
          return false
        }
        started.add(draft.turnId)
        queued.delete(draft.turnId)
        emit(draft)
        return true
      case 'turn_blocked':
        if (
          !started.has(draft.turnId) ||
          completed.has(draft.turnId) ||
          blocked.has(draft.turnId)
        ) {
          return false
        }
        blocked.add(draft.turnId)
        emit(draft)
        return true
      case 'turn_resumed':
        if (!blocked.has(draft.turnId)) return false
        blocked.delete(draft.turnId)
        emit(draft)
        return true
      case 'turn_completed':
        if (!accepted.has(draft.turnId) || completed.has(draft.turnId))
          return false
        // A turn that never started can only be withdrawn as cancelled.
        if (!started.has(draft.turnId) && draft.outcome !== 'cancelled')
          return false
        if (blocked.has(draft.turnId) && draft.outcome === 'done') return false
        completed.add(draft.turnId)
        blocked.delete(draft.turnId)
        queued.delete(draft.turnId)
        emit(draft)
        return true
      case 'admission_dismissed':
        if (!projection.ready || projection.admissionBlocker === null)
          return false
        emit(draft)
        return true
      default:
        if (ADMISSION_BLOCKERS.has(draft.type)) {
          // A blocker before session_ready would reach no projected state.
          if (!projection.ready) return false
          // One active admission blocker at a time; a second failure while one
          // modal is up must not emit another blocker.
          if (projection.admissionBlocker !== null) return false
          emit(draft)
          return true
        }
        return false
    }
  }

  return {
    publish: publishFact,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    subscribeWithSnapshot(listener) {
      listeners.add(listener)
      return lifecycleV2Snapshot(projection, seq)
    },
    snapshot() {
      return lifecycleV2Snapshot(projection, seq)
    },
    hasStarted() {
      return projection.sessionId !== null
    },
    isEnded() {
      return ended
    },
  }
}
