import { beforeEach, describe, expect, test } from 'bun:test'

import {
  connectLifecycleV2Transport,
  currentLifecycleV2Session,
  endLifecycleV2Session,
  publishLifecycleV2,
  resetLifecycleV2SessionForTests,
  startLifecycleV2Session,
  subscribeLifecycleV2WithSnapshot,
} from './v2-session'
import {
  validateLifecycleV2Stream,
  type LifecycleV2Event,
  type LifecycleV2Snapshot,
} from './v2'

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

  test('same-session reconnect swaps the sink without restarting the stream', () => {
    const first: LifecycleV2Event[] = []
    const second: LifecycleV2Event[] = []
    const authority = startLifecycleV2Session('s-1', {
      sink: (event) => first.push(event),
      now: clock(),
    })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    publishLifecycleV2({ type: 'session_ready' })
    const firstCount = first.length
    const reconnected = startLifecycleV2Session('s-1', {
      sink: (event) => second.push(event),
    })
    expect(reconnected).toBe(authority)
    expect(
      publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-1' }),
    ).toBe(true)
    // Old sink is detached; new sink receives only events after reconnect.
    expect(first.length).toBe(firstCount)
    expect(second.length).toBeGreaterThan(0)
    expect(second.every((event) => event.type !== 'session_started')).toBe(true)
    expect(second[0]?.seq).toBe(first[first.length - 1]!.seq + 1)
    expect(validateLifecycleV2Stream([...first, ...second]).ok).toBe(true)
  })

  test('starting a new session id ends the previous stream first', () => {
    const oldEvents: LifecycleV2Event[] = []
    const newEvents: LifecycleV2Event[] = []
    startLifecycleV2Session('s-1', {
      sink: (event) => oldEvents.push(event),
      now: clock(),
    })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    publishLifecycleV2({ type: 'session_ready' })
    publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-1' })
    startLifecycleV2Session('s-2', {
      sink: (event) => newEvents.push(event),
      now: clock(),
    })
    const validation = validateLifecycleV2Stream(oldEvents)
    expect(validation.errors).toEqual([])
    expect(validation.ok).toBe(true)
    expect(oldEvents.at(-1)?.type).toBe('session_ended')
    expect(
      oldEvents.some(
        (event) =>
          event.type === 'turn_completed' &&
          event.turnId === 'turn-1' &&
          event.outcome === 'cancelled',
      ),
    ).toBe(true)
    // The old authority ignores later publishes after the switch.
    const oldCount = oldEvents.length
    publishLifecycleV2({ type: 'session_ready' })
    expect(oldEvents.length).toBe(oldCount)
    expect(newEvents).toEqual([])
  })

  test('subscribe before session_started is rejected', () => {
    startLifecycleV2Session('s-1', { now: clock() })
    expect(subscribeLifecycleV2WithSnapshot(() => {})).toBeNull()
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    const snapshot = subscribeLifecycleV2WithSnapshot(() => {})
    expect(snapshot?.sessionId).toBe('s-1')
  })

  test('ending before session_started discards the authority', () => {
    const events: LifecycleV2Event[] = []
    startLifecycleV2Session('s-1', {
      sink: (event) => events.push(event),
      now: clock(),
    })
    expect(endLifecycleV2Session('user_exit')).toBe(false)
    expect(currentLifecycleV2Session()).toBeNull()
    expect(events).toEqual([])
  })

  test('reconnect emits hello, snapshot, then next event with no gap or duplicate session_started', () => {
    const events: LifecycleV2Event[] = []
    startLifecycleV2Session('s-1', {
      sink: (event) => events.push(event),
      now: clock(),
    })
    publishLifecycleV2({
      type: 'session_started',
      cwd: '/repo',
      model: 'm-9a7e098cc1',
    })
    publishLifecycleV2({ type: 'session_ready' })
    publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-1' })

    const lines: unknown[] = []
    const connection = connectLifecycleV2Transport('s-1', (line) => {
      lines.push(JSON.parse(line))
    })
    expect(lines[0]).toEqual({
      type: 'lifecycle_hello',
      version: 1,
      supported_versions: [1, 2],
    })
    const snapshot = lines[1] as LifecycleV2Snapshot
    expect(snapshot.type).toBe('lifecycle_snapshot')
    expect(snapshot.seq).toBe(events.at(-1)!.seq)
    expect(snapshot.model).toBe('m-9a7e098cc1')
    expect(connection.snapshot).toEqual(snapshot)

    publishLifecycleV2({ type: 'turn_started', turnId: 'turn-1' })
    expect(lines.length).toBe(3)
    const next = lines[2] as LifecycleV2Event
    expect(next.seq).toBe(snapshot.seq + 1)
    expect(next.type).toBe('turn_started')
    expect(
      lines.filter(
        (line) => (line as { type?: string }).type === 'session_started',
      ),
    ).toEqual([])
    // Snapshot + reconnected events replay into the full valid stream.
    const stream = [
      ...events.slice(0, snapshot.seq),
      ...(lines.slice(2) as LifecycleV2Event[]),
    ]
    expect(validateLifecycleV2Stream(stream).ok).toBe(true)
    publishLifecycleV2({
      type: 'turn_completed',
      turnId: 'turn-1',
      outcome: 'done',
    })
    expect((lines.at(-1) as LifecycleV2Event).seq).toBe(events.at(-1)!.seq)
    const reconnectedSeqs = (lines.slice(2) as LifecycleV2Event[]).map(
      (event) => event.seq,
    )
    expect(reconnectedSeqs).toEqual(
      events.slice(snapshot.seq).map((event) => event.seq),
    )
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
    connection.dispose()
    const count = lines.length
    publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-2' })
    expect(lines.length).toBe(count)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a failed snapshot write unsubscribes before rethrowing', () => {
    startLifecycleV2Session('s-1', { now: clock() })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    publishLifecycleV2({ type: 'session_ready' })
    const written: string[] = []
    let failSnapshot = true
    expect(() =>
      connectLifecycleV2Transport('s-1', (line) => {
        written.push(JSON.parse(line).type)
        if (failSnapshot && JSON.parse(line).type === 'lifecycle_snapshot') {
          failSnapshot = false
          throw new Error('socket closed')
        }
      }),
    ).toThrow('socket closed')
    expect(written).toEqual(['lifecycle_hello', 'lifecycle_snapshot'])
    // The listener was detached before the error escaped: later events do not
    // reach the failed transport.
    publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-1' })
    expect(written).toEqual(['lifecycle_hello', 'lifecycle_snapshot'])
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
