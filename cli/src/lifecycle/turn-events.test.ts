import { beforeEach, describe, expect, test } from 'bun:test'

import {
  publishPromptAccepted,
  publishPromptQueued,
  publishQueuedTurnCancelled,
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

  test('queued cancellation validates in a full session ending', () => {
    const events = startReadySession()
    expect(publishPromptAccepted('turn-a')).toBe(true)
    expect(publishPromptQueued('turn-a')).toBe(true)
    expect(publishQueuedTurnCancelled('turn-a')).toBe(true)
    expect(endLifecycleV2Session('user_exit')).toBe(true)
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
})
