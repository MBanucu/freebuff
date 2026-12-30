/**
 * Lifecycle contract v2: one ordered stream of domain facts.
 *
 * See docs/lifecycle-events-v2.md. This module is additive to the v1
 * contract in ./events.ts. It defines the v2 types, validation, the pure
 * state reducer and the snapshot shape. It does not emit, subscribe or do
 * I/O.
 */

export const LIFECYCLE_SCHEMA_VERSION = 2 as const

export const V2_EVENT_TYPES = [
  'session_started',
  'session_ready',
  'session_ended',
  'prompt_queued',
  'prompt_accepted',
  'turn_started',
  'turn_blocked',
  'turn_resumed',
  'turn_completed',
  'released_session',
  'session_taken_over',
  'hours_paywall',
  'session_expired',
  'waiting_room_required',
  'session_model_mismatch',
  'session_superseded',
  'waiting_room_queued',
  'admission_timeout',
  'admission_server_error',
  'admission_refused',
  'admission_failed',
  'admission_error',
  'admission_dismissed',
  'purchase_in_use',
  'state_changed',
] as const

export const V2_TURN_BLOCK_KINDS = ['question', 'permission', 'auth'] as const
export const V2_TURN_OUTCOMES = ['done', 'error', 'cancelled'] as const

export const V2_SESSION_END_REASONS = [
  'status_ended',
  'status_none',
  'status_other',
  'session_released',
  'session_switched',
  'unmount',
] as const

export const V2_PAYWALL_REASONS = ['rate_limited', 'paywall'] as const
export const V2_SUPERSEDED_REASONS = [
  'refunded_start',
  'session_closed',
] as const

/** Blocked state values: `blocked_<cause>` for each blocker and turn block. */
export const V2_STATES = [
  'idle',
  'working',
  'blocked_question',
  'blocked_permission',
  'blocked_auth',
  'blocked_released_session',
  'blocked_session_taken_over',
  'blocked_hours_paywall',
  'blocked_session_expired',
  'blocked_waiting_room_required',
  'blocked_session_model_mismatch',
  'blocked_session_superseded',
  'blocked_waiting_room_queued',
  'blocked_admission_timeout',
  'blocked_admission_server_error',
  'blocked_admission_refused',
  'blocked_admission_failed',
  'blocked_admission_error',
  'blocked_purchase_in_use',
] as const

export const V2_ADMISSION_BLOCKER_TYPES = [
  'released_session',
  'session_taken_over',
  'hours_paywall',
  'session_expired',
  'waiting_room_required',
  'session_model_mismatch',
  'session_superseded',
  'waiting_room_queued',
  'admission_timeout',
  'admission_server_error',
  'admission_refused',
  'admission_failed',
  'admission_error',
  'purchase_in_use',
] as const

export type LifecycleV2EventType = (typeof V2_EVENT_TYPES)[number]
export type V2TurnBlockKind = (typeof V2_TURN_BLOCK_KINDS)[number]
export type V2TurnOutcome = (typeof V2_TURN_OUTCOMES)[number]
export type V2SessionEndReason = (typeof V2_SESSION_END_REASONS)[number]
export type V2PaywallReason = (typeof V2_PAYWALL_REASONS)[number]
export type V2SupersededReason = (typeof V2_SUPERSEDED_REASONS)[number]
export type V2AdmissionBlockerType = (typeof V2_ADMISSION_BLOCKER_TYPES)[number]
export type V2State = (typeof V2_STATES)[number]

/** Fields shared by every v2 event. */
export interface LifecycleV2Envelope {
  /** Contract version; always 2 on this stream. */
  schema_version: 2
  /** Monotonic sequence number starting at 1, increasing by 1 per event. */
  seq: number
  /** Unix epoch timestamp in milliseconds. */
  ts: number
  /** Lifecycle session (conversation) id. Every event belongs to a session. */
  sessionId: string
}

export type V2SessionStartedEvent = LifecycleV2Envelope & {
  type: 'session_started'
  cwd: string
  model?: string
}

export type V2SessionReadyEvent = LifecycleV2Envelope & {
  type: 'session_ready'
}

export type V2SessionEndedEvent = LifecycleV2Envelope & {
  type: 'session_ended'
  reason: V2SessionEndReason
  /** Raw Freebuff status when `reason` is `status_other`. */
  status?: string
}

export type V2PromptQueuedEvent = LifecycleV2Envelope & {
  type: 'prompt_queued'
  turnId: string
}

export type V2PromptAcceptedEvent = LifecycleV2Envelope & {
  type: 'prompt_accepted'
  turnId: string
}

export type V2TurnStartedEvent = LifecycleV2Envelope & {
  type: 'turn_started'
  turnId: string
}

export type V2TurnBlockedEvent = LifecycleV2Envelope & {
  type: 'turn_blocked'
  turnId: string
  kind: V2TurnBlockKind
}

export type V2TurnResumedEvent = LifecycleV2Envelope & {
  type: 'turn_resumed'
  turnId: string
}

export type V2TurnCompletedEvent = LifecycleV2Envelope & {
  type: 'turn_completed'
  turnId: string
  outcome: V2TurnOutcome
}

export type V2ReleasedSessionEvent = LifecycleV2Envelope & {
  type: 'released_session'
}

export type V2SessionTakenOverEvent = LifecycleV2Envelope & {
  type: 'session_taken_over'
}

export type V2HoursPaywallEvent = LifecycleV2Envelope & {
  type: 'hours_paywall'
  reason: V2PaywallReason
}

export type V2SessionExpiredEvent = LifecycleV2Envelope & {
  type: 'session_expired'
}

export type V2WaitingRoomRequiredEvent = LifecycleV2Envelope & {
  type: 'waiting_room_required'
}

export type V2SessionModelMismatchEvent = LifecycleV2Envelope & {
  type: 'session_model_mismatch'
}

export type V2SessionSupersededEvent = LifecycleV2Envelope & {
  type: 'session_superseded'
  reason: V2SupersededReason
}

export type V2WaitingRoomQueuedEvent = LifecycleV2Envelope & {
  type: 'waiting_room_queued'
}

export type V2AdmissionTimeoutEvent = LifecycleV2Envelope & {
  type: 'admission_timeout'
}

export type V2AdmissionServerErrorEvent = LifecycleV2Envelope & {
  type: 'admission_server_error'
}

export type V2AdmissionRefusedEvent = LifecycleV2Envelope & {
  type: 'admission_refused'
}

export type V2AdmissionFailedEvent = LifecycleV2Envelope & {
  type: 'admission_failed'
}

export type V2AdmissionErrorEvent = LifecycleV2Envelope & {
  type: 'admission_error'
  /** Raw admission status or gate code that has no dedicated blocker event. */
  code: string
}

export type V2AdmissionDismissedEvent = LifecycleV2Envelope & {
  type: 'admission_dismissed'
}

export type V2PurchaseInUseEvent = LifecycleV2Envelope & {
  type: 'purchase_in_use'
}

/** Display projection; emitted by core's reducer on the same stream. */
export type V2StateChangedEvent = LifecycleV2Envelope & {
  type: 'state_changed'
  state: V2State
}

export type LifecycleV2Event =
  | V2SessionStartedEvent
  | V2SessionReadyEvent
  | V2SessionEndedEvent
  | V2PromptQueuedEvent
  | V2PromptAcceptedEvent
  | V2TurnStartedEvent
  | V2TurnBlockedEvent
  | V2TurnResumedEvent
  | V2TurnCompletedEvent
  | V2ReleasedSessionEvent
  | V2SessionTakenOverEvent
  | V2HoursPaywallEvent
  | V2SessionExpiredEvent
  | V2WaitingRoomRequiredEvent
  | V2SessionModelMismatchEvent
  | V2SessionSupersededEvent
  | V2WaitingRoomQueuedEvent
  | V2AdmissionTimeoutEvent
  | V2AdmissionServerErrorEvent
  | V2AdmissionRefusedEvent
  | V2AdmissionFailedEvent
  | V2AdmissionErrorEvent
  | V2AdmissionDismissedEvent
  | V2PurchaseInUseEvent
  | V2StateChangedEvent

/** Snapshot sent to a late or reconnecting subscriber. */
export interface LifecycleV2Snapshot {
  type: 'lifecycle_snapshot'
  schema_version: 2
  /** Last seq included in the projection; resume from seq + 1. */
  seq: number
  sessionId: string
  state: V2State | null
  /** Model from `session_started`, present only when that fact had one. */
  model?: string
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isTurnBlockKind(value: unknown): value is V2TurnBlockKind {
  return (
    typeof value === 'string' &&
    (V2_TURN_BLOCK_KINDS as readonly string[]).includes(value)
  )
}

function isTurnOutcome(value: unknown): value is V2TurnOutcome {
  return (
    typeof value === 'string' &&
    (V2_TURN_OUTCOMES as readonly string[]).includes(value)
  )
}

function isV2State(value: unknown): value is V2State {
  return (
    typeof value === 'string' &&
    (V2_STATES as readonly string[]).includes(value)
  )
}

function isSessionEndReason(value: unknown): value is V2SessionEndReason {
  return (
    typeof value === 'string' &&
    (V2_SESSION_END_REASONS as readonly string[]).includes(value)
  )
}

function isPaywallReason(value: unknown): value is V2PaywallReason {
  return (
    typeof value === 'string' &&
    (V2_PAYWALL_REASONS as readonly string[]).includes(value)
  )
}

function isSupersededReason(value: unknown): value is V2SupersededReason {
  return (
    typeof value === 'string' &&
    (V2_SUPERSEDED_REASONS as readonly string[]).includes(value)
  )
}

/** Typed end reason and optional detail for a Freebuff status change. */
export function sessionEndReasonForStatus(status: string): {
  reason: V2SessionEndReason
  status: string
} {
  if (status === 'ended') return { reason: 'status_ended', status }
  if (status === 'none') return { reason: 'status_none', status }
  return { reason: 'status_other', status }
}

/**
 * True when the value has the shape of a v2 lifecycle event: schema_version
 * is 2, the envelope fields are valid, sessionId is a non-empty string, and
 * the payload fields and enum values match the event type.
 */
export function isLifecycleV2Event(value: unknown): value is LifecycleV2Event {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const event = value as Record<string, unknown>
  if (event.schema_version !== LIFECYCLE_SCHEMA_VERSION) return false
  if (
    typeof event.seq !== 'number' ||
    !Number.isSafeInteger(event.seq) ||
    event.seq < 1
  ) {
    return false
  }
  if (
    typeof event.ts !== 'number' ||
    !Number.isFinite(event.ts) ||
    event.ts < 0
  ) {
    return false
  }
  if (!isNonEmptyString(event.sessionId)) return false
  switch (event.type) {
    case 'session_started':
      return (
        isNonEmptyString(event.cwd) &&
        (event.model === undefined || typeof event.model === 'string')
      )
    case 'session_ready':
    case 'released_session':
    case 'session_taken_over':
    case 'session_expired':
    case 'waiting_room_required':
    case 'session_model_mismatch':
    case 'waiting_room_queued':
    case 'admission_timeout':
    case 'admission_server_error':
    case 'admission_refused':
    case 'admission_failed':
    case 'admission_dismissed':
    case 'purchase_in_use':
      return true
    case 'hours_paywall':
      return isPaywallReason(event.reason)
    case 'session_superseded':
      return isSupersededReason(event.reason)
    case 'admission_error':
      return isNonEmptyString(event.code)
    case 'session_ended': {
      if (!isSessionEndReason(event.reason)) return false
      if (event.reason === 'status_other') return isNonEmptyString(event.status)
      return event.status === undefined || isNonEmptyString(event.status)
    }
    case 'prompt_queued':
    case 'prompt_accepted':
    case 'turn_started':
    case 'turn_resumed':
      return isNonEmptyString(event.turnId)
    case 'turn_blocked':
      return isNonEmptyString(event.turnId) && isTurnBlockKind(event.kind)
    case 'turn_completed':
      return isNonEmptyString(event.turnId) && isTurnOutcome(event.outcome)
    case 'state_changed':
      return isV2State(event.state)
    default:
      return false
  }
}

export interface LifecycleV2Projection {
  /** Null until session_ready. */
  state: V2State | null
  sessionId: string | null
  /** Model from session_started, when provided; carried on snapshots. */
  model: string | null
  ready: boolean
  sessionEnded: boolean
  /** Accepted turns that have not completed yet, in acceptance order. */
  openTurnIds: string[]
  /** Turns currently blocked on the user (a set, in block order). */
  blockedTurnIds: string[]
  /** Block kinds aligned with blockedTurnIds, same order. */
  blockedTurnKinds: V2TurnBlockKind[]
  /** Accepted turns waiting in the queue, not started yet. */
  queuedTurnIds: string[]
  /** Admission/session blocker currently active, if any. */
  admissionBlocker: V2AdmissionBlockerType | null
}

export function initialLifecycleV2Projection(): LifecycleV2Projection {
  return {
    state: null,
    sessionId: null,
    model: null,
    ready: false,
    sessionEnded: false,
    openTurnIds: [],
    blockedTurnIds: [],
    blockedTurnKinds: [],
    queuedTurnIds: [],
    admissionBlocker: null,
  }
}

/**
 * Blocked states keep the cause in the state name: an active admission
 * blocker takes precedence over a blocked turn, and the first blocked turn
 * supplies the kind when several turns are blocked.
 */
function deriveV2State(projection: LifecycleV2Projection): V2State | null {
  if (!projection.ready) return null
  if (projection.admissionBlocker !== null) {
    return `blocked_${projection.admissionBlocker}` as V2State
  }
  if (projection.blockedTurnIds.length > 0) {
    const kind = projection.blockedTurnKinds[0]
    if (kind !== undefined) return `blocked_${kind}` as V2State
  }
  if (
    projection.openTurnIds.length > 0 ||
    projection.queuedTurnIds.length > 0
  ) {
    return 'working'
  }
  return 'idle'
}

/**
 * Applies one event to a projection and returns the next projection plus the
 * derived state. `state_changed` entries are ignored: the projection is
 * always rebuilt from facts only, never from emitted state events. This
 * function is pure.
 */
function removeBlockedTurn(
  projection: LifecycleV2Projection,
  turnId: string,
): void {
  const index = projection.blockedTurnIds.indexOf(turnId)
  if (index < 0) return
  projection.blockedTurnIds.splice(index, 1)
  projection.blockedTurnKinds.splice(index, 1)
}

export function applyLifecycleV2Event(
  projection: LifecycleV2Projection,
  event: LifecycleV2Event,
): { projection: LifecycleV2Projection; state: V2State | null } {
  const next: LifecycleV2Projection = {
    ...projection,
    openTurnIds: [...projection.openTurnIds],
    blockedTurnIds: [...projection.blockedTurnIds],
    blockedTurnKinds: [...projection.blockedTurnKinds],
    queuedTurnIds: [...projection.queuedTurnIds],
  }
  if (next.sessionId === null) next.sessionId = event.sessionId

  switch (event.type) {
    case 'session_started':
      next.sessionEnded = false
      next.model = isNonEmptyString(event.model) ? event.model : null
      break
    case 'session_ready':
      next.ready = true
      next.admissionBlocker = null
      break
    case 'session_ended':
      next.sessionEnded = true
      next.openTurnIds = []
      next.blockedTurnIds = []
      next.blockedTurnKinds = []
      next.queuedTurnIds = []
      next.admissionBlocker = null
      break
    case 'prompt_queued':
      next.admissionBlocker = null
      if (!next.queuedTurnIds.includes(event.turnId))
        next.queuedTurnIds.push(event.turnId)
      break
    case 'prompt_accepted':
      next.admissionBlocker = null
      if (!next.openTurnIds.includes(event.turnId))
        next.openTurnIds.push(event.turnId)
      break
    case 'turn_started':
      next.admissionBlocker = null
      next.queuedTurnIds = next.queuedTurnIds.filter(
        (id) => id !== event.turnId,
      )
      if (!next.openTurnIds.includes(event.turnId))
        next.openTurnIds.push(event.turnId)
      break
    case 'turn_blocked':
      if (!next.blockedTurnIds.includes(event.turnId)) {
        next.blockedTurnIds.push(event.turnId)
        next.blockedTurnKinds.push(event.kind)
      }
      break
    case 'turn_resumed':
      next.admissionBlocker = null
      removeBlockedTurn(next, event.turnId)
      break
    case 'turn_completed':
      next.openTurnIds = next.openTurnIds.filter((id) => id !== event.turnId)
      next.queuedTurnIds = next.queuedTurnIds.filter(
        (id) => id !== event.turnId,
      )
      removeBlockedTurn(next, event.turnId)
      break
    case 'released_session':
    case 'session_taken_over':
    case 'hours_paywall':
    case 'session_expired':
    case 'waiting_room_required':
    case 'session_model_mismatch':
    case 'session_superseded':
    case 'waiting_room_queued':
    case 'admission_timeout':
    case 'admission_server_error':
    case 'admission_refused':
    case 'admission_failed':
    case 'admission_error':
    case 'purchase_in_use':
      next.admissionBlocker = event.type
      break
    case 'admission_dismissed':
      next.admissionBlocker = null
      break
    case 'state_changed':
      break
  }

  next.state = event.type === 'session_ended' ? 'idle' : deriveV2State(next)
  return { projection: next, state: next.state }
}

/**
 * Pure replay of a stream into the final projection. Pass the projection
 * from a snapshot to resume from `snapshot.seq + 1` without a gap.
 */
export function reduceLifecycleV2(
  events: LifecycleV2Event[],
  initial: LifecycleV2Projection = initialLifecycleV2Projection(),
): LifecycleV2Projection {
  let projection = initial
  for (const event of events) {
    projection = applyLifecycleV2Event(projection, event).projection
  }
  return projection
}

export function lifecycleV2Snapshot(
  projection: LifecycleV2Projection,
  seq: number,
): LifecycleV2Snapshot {
  return {
    type: 'lifecycle_snapshot',
    schema_version: LIFECYCLE_SCHEMA_VERSION,
    seq,
    sessionId: projection.sessionId ?? '',
    state: projection.state,
    ...(projection.model !== null ? { model: projection.model } : {}),
  }
}

export interface LifecycleV2Validation {
  ok: boolean
  errors: string[]
}

/**
 * Checks the stream invariants on a full v2 event list:
 * - every event passes isLifecycleV2Event;
 * - seq starts at 1 and increases by exactly 1;
 * - all events share one sessionId, session_started is first and appears once,
 *   session_ready precedes the first prompt_accepted, session_ended is last;
 * - each turnId is accepted at most once, queued at most once before it starts,
 *   started at most once, blocked only after it started, resumed only after a
 *   block, and completed exactly once with a valid outcome; a turn that never
 *   started can only complete as cancelled; no event follows a turn's
 *   completion;
 * - state_changed entries are reducer-emitted: one must follow each fact that
 *   changes the projection, its state must match the projection, and no other
 *   state_changed is allowed.
 */
export function validateLifecycleV2Stream(
  events: unknown[],
): LifecycleV2Validation {
  const errors: string[] = []
  let projection = initialLifecycleV2Projection()
  const accepted = new Set<string>()
  const queued = new Set<string>()
  const started = new Set<string>()
  const completed = new Set<string>()
  const blocked = new Set<string>()
  let lastSeq = 0
  let sessionId: string | null = null
  let readySeen = false
  let ended = false
  let pendingStateChange: V2State | null = null

  for (let index = 0; index < events.length; index += 1) {
    const raw = events[index]
    const where = `event[${index}]`
    if (!isLifecycleV2Event(raw)) {
      errors.push(`${where}: invalid v2 event shape`)
      return { ok: false, errors }
    }
    const event = raw
    if (event.seq !== lastSeq + 1) {
      errors.push(`${where}: seq ${event.seq} does not follow ${lastSeq}`)
    }
    lastSeq = event.seq
    if (sessionId === null) sessionId = event.sessionId
    else if (event.sessionId !== sessionId) {
      errors.push(
        `${where}: sessionId ${event.sessionId} differs from ${sessionId}`,
      )
    }
    if (ended) {
      errors.push(`${where}: event after session_ended`)
    }
    if (index === 0 && event.type !== 'session_started') {
      errors.push(`${where}: first event must be session_started`)
    }
    if (index > 0 && event.type === 'session_started') {
      errors.push(`${where}: session_started is allowed only as event[0]`)
    }

    if (pendingStateChange !== null) {
      if (event.type !== 'state_changed') {
        errors.push(
          `${where}: expected state_changed ${pendingStateChange} after the previous fact`,
        )
      } else if (event.state !== pendingStateChange) {
        errors.push(
          `${where}: state_changed ${event.state} does not match projection ${pendingStateChange}`,
        )
      }
      pendingStateChange = null
      continue
    }

    if (event.type === 'state_changed') {
      errors.push(`${where}: unexpected state_changed ${event.state}`)
      continue
    }
    if (event.type === 'session_ended') {
      ended = true
    }

    const previousState = projection.state
    const previousAdmissionBlocker = projection.admissionBlocker
    const applied = applyLifecycleV2Event(projection, event)
    projection = applied.projection

    switch (event.type) {
      case 'admission_dismissed':
        if (previousAdmissionBlocker === null) {
          errors.push(
            `${where}: admission_dismissed without an active admission blocker`,
          )
        }
        break
      case 'session_ready':
        readySeen = true
        break
      case 'prompt_accepted':
        if (!readySeen) {
          errors.push(`${where}: prompt_accepted before session_ready`)
        }
        if (accepted.has(event.turnId)) {
          errors.push(`${where}: duplicate prompt_accepted for ${event.turnId}`)
        }
        accepted.add(event.turnId)
        break
      case 'turn_started':
        if (!accepted.has(event.turnId)) {
          errors.push(
            `${where}: turn_started without prompt_accepted for ${event.turnId}`,
          )
        }
        if (started.has(event.turnId)) {
          errors.push(`${where}: duplicate turn_started for ${event.turnId}`)
        }
        if (completed.has(event.turnId)) {
          errors.push(
            `${where}: turn_started after turn_completed for ${event.turnId}`,
          )
        }
        started.add(event.turnId)
        break
      case 'prompt_queued':
        if (!accepted.has(event.turnId)) {
          errors.push(
            `${where}: prompt_queued without prompt_accepted for ${event.turnId}`,
          )
        }
        if (queued.has(event.turnId)) {
          errors.push(`${where}: duplicate prompt_queued for ${event.turnId}`)
        }
        if (started.has(event.turnId)) {
          errors.push(
            `${where}: prompt_queued after turn_started for ${event.turnId}`,
          )
        }
        if (completed.has(event.turnId)) {
          errors.push(
            `${where}: prompt_queued after turn_completed for ${event.turnId}`,
          )
        }
        queued.add(event.turnId)
        break
      case 'turn_blocked':
        if (!started.has(event.turnId)) {
          errors.push(
            `${where}: turn_blocked before turn_started for ${event.turnId}`,
          )
        }
        if (completed.has(event.turnId)) {
          errors.push(
            `${where}: turn_blocked after turn_completed for ${event.turnId}`,
          )
        }
        if (blocked.has(event.turnId)) {
          errors.push(`${where}: duplicate turn_blocked for ${event.turnId}`)
        }
        blocked.add(event.turnId)
        break
      case 'turn_resumed':
        if (!blocked.has(event.turnId)) {
          errors.push(
            `${where}: turn_resumed without turn_blocked for ${event.turnId}`,
          )
        }
        blocked.delete(event.turnId)
        break
      case 'turn_completed':
        if (!accepted.has(event.turnId)) {
          errors.push(
            `${where}: turn_completed without prompt_accepted for ${event.turnId}`,
          )
        }
        if (!started.has(event.turnId) && event.outcome !== 'cancelled') {
          errors.push(
            `${where}: turn_completed ${event.outcome} before turn_started for ${event.turnId}`,
          )
        }
        if (completed.has(event.turnId)) {
          errors.push(`${where}: duplicate turn_completed for ${event.turnId}`)
        }
        if (blocked.has(event.turnId)) {
          if (event.outcome === 'done') {
            errors.push(
              `${where}: turn_completed done while blocked for ${event.turnId}`,
            )
          }
          blocked.delete(event.turnId)
        }
        completed.add(event.turnId)
        break
      default:
        break
    }

    // session_ended is terminal and does not emit a state_changed after it.
    if (event.type !== 'session_ended' && applied.state !== previousState) {
      pendingStateChange = applied.state
    }
  }

  if (pendingStateChange !== null) {
    errors.push(`stream ended before state_changed ${pendingStateChange}`)
  }

  return { ok: errors.length === 0, errors }
}
