import { beforeEach, describe, expect, test } from 'bun:test'

import {
  currentActiveTurnId,
  flushPendingPromptQueued,
  publishPromptAccepted,
  publishPromptQueued,
  publishQueuedTurnCancelled,
  publishTurnBlocked,
  publishTurnCompleted,
  publishTurnCompletedDone,
  publishTurnResumed,
  publishTurnStarted,
  resetTurnEventTrackingForTests,
} from './turn-events'
import {
  endLifecycleV2Session,
  publishLifecycleV2,
  resetLifecycleV2SessionForTests,
  startLifecycleV2Session,
} from './v2-session'
import { validateLifecycleV2Stream, type LifecycleV2Event } from './v2'

const baseTs = 1_766_400_000_000

function clock(): () => number {
  let tick = 0
  return () => baseTs + tick++ * 100
}

function startReadySession(
  sessionId = 's-1',
  sink?: (event: LifecycleV2Event) => void,
) {
  const events: LifecycleV2Event[] = []
  startLifecycleV2Session(sessionId, {
    sink: (event) => {
      events.push(event)
      sink?.(event)
    },
    now: clock(),
  })
  publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
  publishLifecycleV2({ type: 'session_ready' })
  return events
}

function startReadySessionForPending(): LifecycleV2Event[] {
  const events: LifecycleV2Event[] = []
  startLifecycleV2Session('s-1', {
    sink: (event) => events.push(event),
    now: clock(),
  })
  publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
  return events
}

function types(events: LifecycleV2Event[]): string[] {
  return events.map((event) =>
    event.type === 'turn_completed'
      ? `${event.type}:${event.outcome}`
      : event.type,
  )
}

beforeEach(() => {
  resetTurnEventTrackingForTests()
  resetLifecycleV2SessionForTests()
})

describe('turn event emit points', () => {
  test('prompt_accepted is published once per turnId across requeue and retry', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-a')).toBe(true)
    expect(publishPromptAccepted('turn-a')).toBe(false)
    expect(publishPromptQueued('turn-a')).toBe(true)
    expect(publishPromptQueued('turn-a')).toBe(false)
    // Requeue/retry calls acceptance again with the same id: still ignored.
    expect(publishPromptAccepted('turn-a')).toBe(false)

    expect(types(events).filter((type) => type === 'prompt_accepted')).toEqual([
      'prompt_accepted',
    ])
    expect(types(events).filter((type) => type === 'prompt_queued')).toEqual([
      'prompt_queued',
    ])
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('dropping a queued turn cancels it before it started', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-a')).toBe(true)
    expect(publishPromptQueued('turn-a')).toBe(true)
    expect(publishQueuedTurnCancelled('turn-a')).toBe(true)
    expect(publishQueuedTurnCancelled('turn-a')).toBe(false)
    expect(publishPromptQueued('turn-a')).toBe(false)
    expect(publishPromptAccepted('turn-a')).toBe(false)

    expect(types(events)).toContain('turn_completed:cancelled')
    expect(types(events)).not.toContain('turn_started')
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('dropping an accepted prompt before it was marked queued cancels it too', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-a')).toBe(true)
    expect(publishQueuedTurnCancelled('turn-a')).toBe(true)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('cancel without an accepted turn is ignored', () => {
    const events = startReadySession()
    expect(publishQueuedTurnCancelled('turn-unknown')).toBe(false)
    expect(types(events)).not.toContain('turn_completed:cancelled')
  })

  test('prompt_queued emits acceptance first if the session was not ready yet', () => {
    const events: LifecycleV2Event[] = []
    startLifecycleV2Session('s-1', {
      sink: (event) => events.push(event),
      now: clock(),
    })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    expect(publishPromptAccepted('turn-a')).toBe(false)
    expect(publishPromptQueued('turn-a')).toBe(false)
    publishLifecycleV2({ type: 'session_ready' })
    expect(publishPromptQueued('turn-a')).toBe(true)
    expect(types(events)).toContain('prompt_accepted')
    expect(types(events)).toContain('prompt_queued')
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a wait observed before session_ready flushes accepted, queued, then started', () => {
    const events: LifecycleV2Event[] = []
    startLifecycleV2Session('s-1', {
      sink: (event) => events.push(event),
      now: clock(),
    })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    // Queue defers the prompt while the session is not ready yet.
    expect(publishPromptQueued('turn-a')).toBe(false)
    expect(publishPromptAccepted('turn-a')).toBe(false)
    publishLifecycleV2({ type: 'session_ready' })
    // Starting the prompt flushes the real wait before turn_started.
    expect(publishTurnStarted('turn-a')).toBe(true)

    expect(
      types(events).filter((type) =>
        ['prompt_accepted', 'prompt_queued', 'turn_started'].includes(type),
      ),
    ).toEqual(['prompt_accepted', 'prompt_queued', 'turn_started'])
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a pending wait is discarded when the row is dropped before acceptance', () => {
    const events = startReadySessionForPending()
    expect(publishPromptQueued('turn-a')).toBe(false)
    expect(publishQueuedTurnCancelled('turn-a')).toBe(false)
    publishLifecycleV2({ type: 'session_ready' })
    expect(flushPendingPromptQueued()).toBe(false)
    expect(types(events)).not.toContain('prompt_accepted')
    expect(types(events)).not.toContain('prompt_queued')
    expect(types(events)).not.toContain('turn_completed:cancelled')

    // Starting later emits accepted + started, but no stale prompt_queued.
    expect(publishTurnStarted('turn-a')).toBe(true)
    expect(
      types(events).filter((type) =>
        ['prompt_accepted', 'prompt_queued', 'turn_started'].includes(type),
      ),
    ).toEqual(['prompt_accepted', 'turn_started'])
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a wait observed before any session flushes on a new ready session', () => {
    const events: LifecycleV2Event[] = []
    expect(publishPromptQueued('turn-a')).toBe(false)
    startLifecycleV2Session('s-1', {
      sink: (event) => events.push(event),
      now: clock(),
    })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    publishLifecycleV2({ type: 'session_ready' })
    expect(publishTurnStarted('turn-a')).toBe(true)
    expect(
      types(events).filter((type) =>
        ['prompt_accepted', 'prompt_queued', 'turn_started'].includes(type),
      ),
    ).toEqual(['prompt_accepted', 'prompt_queued', 'turn_started'])
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a started turn cannot be cancelled as a queued drop', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-a')).toBe(true)
    expect(publishTurnStarted('turn-a')).toBe(true)
    expect(publishQueuedTurnCancelled('turn-a')).toBe(false)
    expect(types(events)).not.toContain('turn_completed:cancelled')
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('started turn completes as done or error, and done/error require start', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-a')).toBe(true)
    expect(publishTurnCompleted('turn-a', 'done')).toBe(false)
    expect(publishTurnCompleted('turn-a', 'error')).toBe(false)
    // Cancelling a never-started accepted turn is still allowed.
    expect(publishTurnCompleted('turn-a', 'cancelled')).toBe(true)
    expect(publishTurnCompleted('turn-a', 'cancelled')).toBe(false)

    expect(publishPromptAccepted('turn-b')).toBe(true)
    expect(publishTurnStarted('turn-b')).toBe(true)
    expect(publishTurnCompleted('turn-b', 'done')).toBe(true)
    expect(publishTurnCompleted('turn-b', 'done')).toBe(false)

    expect(publishPromptAccepted('turn-c')).toBe(true)
    expect(publishTurnStarted('turn-c')).toBe(true)
    expect(publishTurnCompleted('turn-c', 'error')).toBe(true)
    expect(publishTurnCompleted('turn-c', 'cancelled')).toBe(false)

    expect(
      types(events).filter((type) => type.startsWith('turn_completed')),
    ).toEqual([
      'turn_completed:cancelled',
      'turn_completed:done',
      'turn_completed:error',
    ])
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('cancelling an unaccepted pending wait removes its marker', () => {
    const events: LifecycleV2Event[] = []
    startLifecycleV2Session('s-1', {
      sink: (event) => events.push(event),
      now: clock(),
    })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    expect(publishPromptQueued('turn-x')).toBe(false)
    expect(publishTurnCompleted('turn-x', 'cancelled')).toBe(false)
    publishLifecycleV2({ type: 'session_ready' })
    expect(publishTurnStarted('turn-y')).toBe(true)
    expect(types(events).some((type) => type.includes('turn-x'))).toBe(false)
    expect(
      events.some((event) => 'turnId' in event && event.turnId === 'turn-x'),
    ).toBe(false)
    expect(
      types(events).filter((type) =>
        ['prompt_accepted', 'prompt_queued', 'turn_started'].includes(type),
      ),
    ).toEqual(['prompt_accepted', 'turn_started'])
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('cancelling a pending wait with no active authority clears the marker', () => {
    expect(publishPromptQueued('turn-x')).toBe(false)
    expect(publishTurnCompleted('turn-x', 'cancelled')).toBe(false)
    const events = startReadySession()
    expect(publishTurnStarted('turn-y')).toBe(true)
    expect(
      events.some((event) => 'turnId' in event && event.turnId === 'turn-x'),
    ).toBe(false)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a started turn blocks on a question and resumes once', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-q')).toBe(true)
    expect(publishTurnBlocked('turn-q', 'question')).toBe(false)
    expect(publishTurnStarted('turn-q')).toBe(true)
    expect(currentActiveTurnId()).toBe('turn-q')
    expect(publishTurnBlocked('turn-q', 'question')).toBe(true)
    expect(publishTurnBlocked('turn-q', 'question')).toBe(false)
    expect(
      events.some(
        (event) =>
          event.type === 'state_changed' && event.state === 'blocked_question',
      ),
    ).toBe(true)
    expect(publishTurnResumed('turn-q')).toBe(true)
    expect(publishTurnResumed('turn-q')).toBe(false)
    expect(publishTurnCompleted('turn-q', 'done')).toBe(true)
    expect(currentActiveTurnId()).toBeUndefined()
    expect(types(events)).toContain('turn_blocked')
    expect(types(events)).toContain('turn_resumed')
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a blocked turn can complete as cancelled but not done', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-q')).toBe(true)
    expect(publishTurnStarted('turn-q')).toBe(true)
    expect(publishTurnBlocked('turn-q', 'question')).toBe(true)
    expect(publishTurnCompleted('turn-q', 'done')).toBe(false)
    expect(publishTurnCompleted('turn-q', 'cancelled')).toBe(true)
    expect(currentActiveTurnId()).toBeUndefined()
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a refused done while blocked does not suppress the fallback completion', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-b')).toBe(true)
    expect(publishTurnStarted('turn-b')).toBe(true)
    expect(publishTurnBlocked('turn-b', 'question')).toBe(true)
    // A done completion while still blocked is refused, then a fallback error
    // completion is still accepted and closes the turn.
    expect(publishTurnCompleted('turn-b', 'done')).toBe(false)
    expect(publishTurnCompleted('turn-b', 'error')).toBe(true)
    expect(publishTurnCompleted('turn-b', 'error')).toBe(false)
    expect(currentActiveTurnId()).toBeUndefined()
    expect(
      types(events).filter((type) => type.startsWith('turn_completed')),
    ).toEqual(['turn_completed:error'])
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a successful completion resolves a stale question block and stays done', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-d')).toBe(true)
    expect(publishTurnStarted('turn-d')).toBe(true)
    expect(publishTurnBlocked('turn-d', 'question')).toBe(true)
    // The strict helper refuses done while blocked; the resolving helper clears
    // the stale block first and records the successful outcome.
    expect(publishTurnCompleted('turn-d', 'done')).toBe(false)
    expect(publishTurnCompletedDone('turn-d')).toBe(true)
    expect(publishTurnCompletedDone('turn-d')).toBe(false)
    expect(currentActiveTurnId()).toBeUndefined()
    expect(types(events)).toContain('turn_resumed')
    expect(
      types(events).filter((type) => type.startsWith('turn_completed')),
    ).toEqual(['turn_completed:done'])
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('permission and auth block kinds emit and validate when a surface maps them', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-p')).toBe(true)
    expect(publishTurnStarted('turn-p')).toBe(true)
    expect(publishTurnBlocked('turn-p', 'permission')).toBe(true)
    expect(publishTurnResumed('turn-p')).toBe(true)
    expect(publishTurnCompleted('turn-p', 'done')).toBe(true)

    expect(publishPromptAccepted('turn-a')).toBe(true)
    expect(publishTurnStarted('turn-a')).toBe(true)
    expect(publishTurnBlocked('turn-a', 'auth')).toBe(true)
    expect(publishTurnCompletedDone('turn-a')).toBe(true)

    expect(
      events.some(
        (event) =>
          event.type === 'turn_blocked' &&
          event.turnId === 'turn-p' &&
          event.kind === 'permission',
      ),
    ).toBe(true)
    expect(
      events.some(
        (event) =>
          event.type === 'turn_blocked' &&
          event.turnId === 'turn-a' &&
          event.kind === 'auth',
      ),
    ).toBe(true)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('queued cancellation validates in a full session ending', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-a')).toBe(true)
    expect(publishPromptQueued('turn-a')).toBe(true)
    expect(publishQueuedTurnCancelled('turn-a')).toBe(true)
    expect(endLifecycleV2Session('unmount')).toBe(true)
    const validation = validateLifecycleV2Stream(events)
    expect(validation.errors).toEqual([])
    expect(validation.ok).toBe(true)
    expect(
      types(events).filter((type) => type === 'turn_completed:cancelled'),
    ).toEqual(['turn_completed:cancelled'])
  })

  test('a new session resets tracking and can accept the same turnId again', () => {
    startReadySession('s-1')
    expect(publishPromptAccepted('turn-a')).toBe(true)
    expect(publishPromptAccepted('turn-a')).toBe(false)

    const second = startReadySession('s-2')
    expect(publishPromptAccepted('turn-a')).toBe(true)
    expect(types(second).filter((type) => type === 'prompt_accepted')).toEqual([
      'prompt_accepted',
    ])
    expect(validateLifecycleV2Stream(second).ok).toBe(true)
  })

  test('a session switch clears stale queued/completed state for reused turnIds', () => {
    startReadySession('s-1')
    // turn-a is completed as cancelled on s-1; turn-b is still queued on s-1.
    expect(publishPromptAccepted('turn-a')).toBe(true)
    expect(publishPromptQueued('turn-a')).toBe(true)
    expect(publishQueuedTurnCancelled('turn-a')).toBe(true)
    expect(publishPromptAccepted('turn-b')).toBe(true)
    expect(publishPromptQueued('turn-b')).toBe(true)

    const second = startReadySession('s-2')
    // Reusing both ids on the new stream must not see the previous session's
    // queued/completed sets: queued emits acceptance+queued, cancel completes.
    expect(publishPromptQueued('turn-a')).toBe(true)
    expect(publishQueuedTurnCancelled('turn-a')).toBe(true)
    expect(publishPromptQueued('turn-b')).toBe(true)
    expect(publishQueuedTurnCancelled('turn-b')).toBe(true)

    expect(
      types(second).filter((type) =>
        [
          'prompt_accepted',
          'prompt_queued',
          'turn_completed:cancelled',
        ].includes(type),
      ),
    ).toEqual([
      'prompt_accepted',
      'prompt_queued',
      'turn_completed:cancelled',
      'prompt_accepted',
      'prompt_queued',
      'turn_completed:cancelled',
    ])
    expect(validateLifecycleV2Stream(second).ok).toBe(true)
  })
})
