/**
 * consumer-neutral lifecycle event contract for the CLI.
 *
 * See docs/lifecycle-events.md for payloads, ordering rules, the
 * no-subscriber no-op guarantee, and the store-derived event decision.
 *
 * This module defines types, a type guard and an NDJSON serializer only. It
 * does not emit, subscribe or do I/O.
 */

export const LIFECYCLE_EVENT_TYPES = [
  'session_started',
  'session_ready',
  'session_ended',
  'prompt_accepted',
  'turn_started',
  'turn_blocked',
  'turn_resumed',
  'turn_completed',
  'state_changed',
] as const

export const TURN_BLOCK_KINDS = ['question', 'permission', 'auth'] as const
export const TURN_OUTCOMES = ['done', 'error', 'cancelled'] as const
export const LIFECYCLE_STATES = ['idle', 'working', 'blocked'] as const

export type LifecycleEventType = (typeof LIFECYCLE_EVENT_TYPES)[number]
export type TurnBlockKind = (typeof TURN_BLOCK_KINDS)[number]
export type TurnOutcome = (typeof TURN_OUTCOMES)[number]
export type LifecycleState = (typeof LIFECYCLE_STATES)[number]

/** Fields shared by every lifecycle event. */
export interface LifecycleEventEnvelope {
  /** Monotonic sequence number starting at 1. */
  seq: number
  /** Unix epoch timestamp in milliseconds. */
  ts: number
}

export type SessionStartedEvent = LifecycleEventEnvelope & {
  type: 'session_started'
  sessionId: string
  cwd: string
  /**
   * Selected model identifier at session start (catalog key, compiled model
   * id, or display name), when the consumer can use it to rebuild a launch
   * command. Consumers must treat it as opaque metadata and validate it
   * before running anything.
   */
  model?: string
}

export type SessionReadyEvent = LifecycleEventEnvelope & {
  type: 'session_ready'
  sessionId: string
}

export type SessionEndedEvent = LifecycleEventEnvelope & {
  type: 'session_ended'
  sessionId: string
  reason?: string
}

export type PromptAcceptedEvent = LifecycleEventEnvelope & {
  type: 'prompt_accepted'
  turnId: string
}

export type TurnStartedEvent = LifecycleEventEnvelope & {
  type: 'turn_started'
  turnId: string
}

export type TurnBlockedEvent = LifecycleEventEnvelope & {
  type: 'turn_blocked'
  turnId: string
  kind: TurnBlockKind
}

export type TurnResumedEvent = LifecycleEventEnvelope & {
  type: 'turn_resumed'
  turnId: string
}

export type TurnCompletedEvent = LifecycleEventEnvelope & {
  type: 'turn_completed'
  turnId: string
  outcome: TurnOutcome
}

export type StateChangedEvent = LifecycleEventEnvelope & {
  type: 'state_changed'
  state: LifecycleState
}

export type LifecycleEvent =
  | SessionStartedEvent
  | SessionReadyEvent
  | SessionEndedEvent
  | PromptAcceptedEvent
  | TurnStartedEvent
  | TurnBlockedEvent
  | TurnResumedEvent
  | TurnCompletedEvent
  | StateChangedEvent

function isTurnBlockKind(value: unknown): value is TurnBlockKind {
  return (
    typeof value === 'string' &&
    (TURN_BLOCK_KINDS as readonly string[]).includes(value)
  )
}

function isTurnOutcome(value: unknown): value is TurnOutcome {
  return (
    typeof value === 'string' &&
    (TURN_OUTCOMES as readonly string[]).includes(value)
  )
}

function isLifecycleState(value: unknown): value is LifecycleState {
  return (
    typeof value === 'string' &&
    (LIFECYCLE_STATES as readonly string[]).includes(value)
  )
}

/**
 * Returns true when the value has the shape of a lifecycle event: a valid
 * envelope (`seq` is a safe integer >= 1, `ts` is a finite number >= 0) and
 * the required payload fields and enum values for its `type`.
 */
export function isLifecycleEvent(value: unknown): value is LifecycleEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const event = value as Record<string, unknown>
  const seq = event.seq
  const ts = event.ts
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) {
    return false
  }
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts < 0) {
    return false
  }
  switch (event.type) {
    case 'session_started':
      return (
        typeof event.sessionId === 'string' &&
        typeof event.cwd === 'string' &&
        (event.model === undefined || typeof event.model === 'string')
      )
    case 'session_ready':
      return typeof event.sessionId === 'string'
    case 'session_ended':
      return (
        typeof event.sessionId === 'string' &&
        (event.reason === undefined || typeof event.reason === 'string')
      )
    case 'prompt_accepted':
    case 'turn_started':
    case 'turn_resumed':
      return typeof event.turnId === 'string'
    case 'turn_blocked':
      return typeof event.turnId === 'string' && isTurnBlockKind(event.kind)
    case 'turn_completed':
      return typeof event.turnId === 'string' && isTurnOutcome(event.outcome)
    case 'state_changed':
      return isLifecycleState(event.state)
    default:
      return false
  }
}

/**
 * Serializes one event as one NDJSON line: a JSON object followed by "\n".
 * The event must already satisfy the LifecycleEvent type.
 */
export function serializeLifecycleEvent(event: LifecycleEvent): string {
  return `${JSON.stringify(event)}\n`
}
