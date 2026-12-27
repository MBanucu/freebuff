import { beforeEach, describe, expect, test } from 'bun:test'

import {
  currentLifecycleV2Session,
  endLifecycleV2Session,
  publishLifecycleV2,
  resetLifecycleV2SessionForTests,
  startLifecycleV2Session,
  subscribeLifecycleV2WithSnapshot,
} from './v2-session'
import { validateLifecycleV2Stream, type LifecycleV2Event } from './v2'

const baseTs = 1_766_400_000_000

function clock(): () => number {
  let tick = 0
  return () => baseTs + tick++ * 100
}

beforeEach(() => {
  resetLifecycleV2SessionForTests()
})

describe('shared lifecycle v2 session', () => {
  test('hooks publishing through one shared session produce one ordered stream', () => {
    const events: LifecycleV2Event[] = []
    const authority = startLifecycleV2Session('s-1', {
      sink: (event) => events.push(event),
      now: clock(),
    })
    expect(startLifecycleV2Session('s-1')).toBe(authority)
    expect(currentLifecycleV2Session()?.sessionId).toBe('s-1')

    // Session layer publishes.
    expect(publishLifecycleV2({ type: 'session_started', cwd: '/repo' })).toBe(
      true,
    )
    expect(publishLifecycleV2({ type: 'session_ready' })).toBe(true)
    // Queue layer publishes.
    expect(
      publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-1' }),
    ).toBe(true)
    expect(
      publishLifecycleV2({ type: 'prompt_queued', turnId: 'turn-1' }),
    ).toBe(true)
    // Send layer publishes.
    expect(publishLifecycleV2({ type: 'turn_started', turnId: 'turn-1' })).toBe(
      true,
    )
    expect(
      publishLifecycleV2({
        type: 'turn_completed',
        turnId: 'turn-1',
        outcome: 'done',
      }),
    ).toBe(true)
    // Session layer ends.
    expect(endLifecycleV2Session('user_exit')).toBe(true)

    const validation = validateLifecycleV2Stream(events)
    expect(validation.errors).toEqual([])
    expect(validation.ok).toBe(true)
    expect(events.map((event) => event.seq)).toEqual(
      events.map((_event, index) => index + 1),
    )
  })

  test('publish before a session starts is ignored', () => {
    expect(publishLifecycleV2({ type: 'session_ready' })).toBe(false)
    expect(endLifecycleV2Session()).toBe(false)
    expect(subscribeLifecycleV2WithSnapshot(() => {})).toBeNull()
  })

  test('a new session id starts a fresh seq stream', () => {
    const first: LifecycleV2Event[] = []
    const second: LifecycleV2Event[] = []
    startLifecycleV2Session('s-1', {
      sink: (event) => first.push(event),
      now: clock(),
    })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    publishLifecycleV2({ type: 'session_ready' })
    expect(endLifecycleV2Session('user_exit')).toBe(true)

    startLifecycleV2Session('s-2', {
      sink: (event) => second.push(event),
      now: clock(),
    })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    publishLifecycleV2({ type: 'session_ready' })
    expect(second[0]?.seq).toBe(1)
    expect(second[0]?.sessionId).toBe('s-2')
    expect(validateLifecycleV2Stream(first).ok).toBe(true)
    expect(validateLifecycleV2Stream(second).ok).toBe(true)
  })

  test('ended session ignores later publishes until a new session starts', () => {
    const events: LifecycleV2Event[] = []
    startLifecycleV2Session('s-1', {
      sink: (event) => events.push(event),
      now: clock(),
    })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    publishLifecycleV2({ type: 'session_ready' })
    publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-1' })
    expect(endLifecycleV2Session('user_exit')).toBe(true)
    const count = events.length
    expect(
      publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-2' }),
    ).toBe(false)
    expect(currentLifecycleV2Session()).toBeNull()
    expect(events.length).toBe(count)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('late subscriber through the shared accessor gets snapshot and later events', () => {
    const events: LifecycleV2Event[] = []
    startLifecycleV2Session('s-1', {
      sink: (event) => events.push(event),
      now: clock(),
    })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    publishLifecycleV2({ type: 'session_ready' })
    publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-1' })
    const late: LifecycleV2Event[] = []
    const snapshot = subscribeLifecycleV2WithSnapshot((event) =>
      late.push(event),
    )
    expect(snapshot?.state).toBe('working')
    expect(snapshot?.seq).toBe(events[events.length - 1]!.seq)
    publishLifecycleV2({ type: 'turn_started', turnId: 'turn-1' })
    publishLifecycleV2({ type: 'session_ended', reason: 'user_exit' })
    expect(late[0]?.seq).toBe((snapshot?.seq ?? 0) + 1)
    expect(
      validateLifecycleV2Stream([
        ...events.slice(0, snapshot?.seq ?? 0),
        ...late,
      ]).ok,
    ).toBe(true)
  })
})
