import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { createLifecycleV2Authority } from './v2-authority'
import {
  reduceLifecycleV2,
  validateLifecycleV2Stream,
  type LifecycleV2Event,
} from './v2'

interface GoldenFixture {
  schema_version: number
  fixture_revision: number
  sequences: Record<string, { events: LifecycleV2Event[] }>
}

const fixturePath = join(
  import.meta.dir,
  'fixtures',
  'lifecycle-v2.golden.json',
)
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as GoldenFixture
const baseTs = 1_766_400_000_000

function makeClock(): () => number {
  let tick = 0
  return () => baseTs + tick++ * 100
}

function collectFacts(
  events: LifecycleV2Event[],
): Omit<LifecycleV2Event, 'schema_version' | 'seq' | 'ts' | 'sessionId'>[] {
  return events
    .filter((event) => event.type !== 'state_changed')
    .map((event) => {
      const {
        schema_version: _v,
        seq: _s,
        ts: _t,
        sessionId: _id,
        ...fact
      } = event
      return fact as Omit<
        LifecycleV2Event,
        'schema_version' | 'seq' | 'ts' | 'sessionId'
      >
    })
}

describe('lifecycle v2 authority', () => {
  test.each(Object.keys(fixture.sequences))(
    '%s output matches the frozen golden fixture and validates',
    (name) => {
      const sequence = fixture.sequences[name]
      if (!sequence) throw new Error(`missing fixture ${name}`)
      const events: LifecycleV2Event[] = []
      const authority = createLifecycleV2Authority({
        sessionId: 's-golden',
        sink: (event) => events.push(event),
        now: makeClock(),
      })
      for (const fact of collectFacts(sequence.events)) {
        // Facts are valid drafts by construction in the fixture.
        expect(authority.publish(fact as never)).toBe(true)
      }
      expect(events).toEqual(sequence.events)
      expect(validateLifecycleV2Stream(events).ok).toBe(true)
    },
  )

  test('duplicate publish calls are ignored', () => {
    const events: LifecycleV2Event[] = []
    const authority = createLifecycleV2Authority({
      sessionId: 's-1',
      sink: (event) => events.push(event),
      now: makeClock(),
    })
    expect(authority.publish({ type: 'session_started', cwd: '/repo' })).toBe(
      true,
    )
    expect(authority.publish({ type: 'session_started', cwd: '/repo' })).toBe(
      false,
    )
    expect(authority.publish({ type: 'session_ready' })).toBe(true)
    expect(authority.publish({ type: 'session_ready' })).toBe(false)
    expect(authority.publish({ type: 'prompt_accepted', turnId: 't-1' })).toBe(
      true,
    )
    expect(authority.publish({ type: 'prompt_accepted', turnId: 't-1' })).toBe(
      false,
    )
    expect(authority.publish({ type: 'turn_started', turnId: 't-1' })).toBe(
      true,
    )
    expect(authority.publish({ type: 'turn_started', turnId: 't-1' })).toBe(
      false,
    )
    expect(authority.publish({ type: 'prompt_queued', turnId: 't-1' })).toBe(
      false,
    )
    expect(
      authority.publish({
        type: 'turn_completed',
        turnId: 't-1',
        outcome: 'done',
      }),
    ).toBe(true)
    expect(
      authority.publish({
        type: 'turn_completed',
        turnId: 't-1',
        outcome: 'done',
      }),
    ).toBe(false)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('same turnId is kept across queueing, requeue-before-start and duplicates', () => {
    const events: LifecycleV2Event[] = []
    const authority = createLifecycleV2Authority({
      sessionId: 's-1',
      sink: (event) => events.push(event),
      now: makeClock(),
    })
    authority.publish({ type: 'session_started', cwd: '/repo' })
    authority.publish({ type: 'session_ready' })
    expect(
      authority.publish({ type: 'prompt_accepted', turnId: 'turn-a' }),
    ).toBe(true)
    expect(authority.publish({ type: 'prompt_queued', turnId: 'turn-a' })).toBe(
      true,
    )
    // A requeue before start keeps the same turnId and does not re-accept it.
    expect(
      authority.publish({ type: 'prompt_accepted', turnId: 'turn-a' }),
    ).toBe(false)
    expect(authority.publish({ type: 'prompt_queued', turnId: 'turn-a' })).toBe(
      false,
    )
    expect(authority.publish({ type: 'turn_started', turnId: 'turn-a' })).toBe(
      true,
    )
    expect(
      authority.publish({
        type: 'turn_completed',
        turnId: 'turn-a',
        outcome: 'error',
      }),
    ).toBe(true)
    // A retry reuses the same turnId only after the turn completed; with the
    // same id it is a duplicate and is ignored.
    expect(
      authority.publish({
        type: 'turn_completed',
        turnId: 'turn-a',
        outcome: 'error',
      }),
    ).toBe(false)
    const turnIds = new Set(
      events
        .filter((event) => event.type !== 'state_changed' && 'turnId' in event)
        .map((event) => (event as { turnId: string }).turnId),
    )
    expect([...turnIds]).toEqual(['turn-a'])
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a queued turn can be cancelled before turn_started', () => {
    const events: LifecycleV2Event[] = []
    const authority = createLifecycleV2Authority({
      sessionId: 's-1',
      sink: (event) => events.push(event),
      now: makeClock(),
    })
    authority.publish({ type: 'session_started', cwd: '/repo' })
    authority.publish({ type: 'session_ready' })
    authority.publish({ type: 'prompt_accepted', turnId: 't-1' })
    authority.publish({ type: 'prompt_queued', turnId: 't-1' })
    expect(
      authority.publish({
        type: 'turn_completed',
        turnId: 't-1',
        outcome: 'done',
      }),
    ).toBe(false)
    expect(
      authority.publish({
        type: 'turn_completed',
        turnId: 't-1',
        outcome: 'cancelled',
      }),
    ).toBe(true)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
    expect(authority.snapshot().state).toBe('idle')
  })

  test('session_ended completes open and queued turns before the terminal event', () => {
    const events: LifecycleV2Event[] = []
    const authority = createLifecycleV2Authority({
      sessionId: 's-1',
      sink: (event) => events.push(event),
      now: makeClock(),
    })
    authority.publish({ type: 'session_started', cwd: '/repo' })
    authority.publish({ type: 'session_ready' })
    authority.publish({ type: 'prompt_accepted', turnId: 't-1' })
    authority.publish({ type: 'turn_started', turnId: 't-1' })
    authority.publish({ type: 'prompt_accepted', turnId: 't-2' })
    authority.publish({ type: 'prompt_queued', turnId: 't-2' })
    expect(
      authority.publish({ type: 'session_ended', reason: 'unmount' }),
    ).toBe(true)
    expect(authority.isEnded()).toBe(true)
    expect(authority.publish({ type: 'prompt_accepted', turnId: 't-3' })).toBe(
      false,
    )

    const validation = validateLifecycleV2Stream(events)
    expect(validation.errors).toEqual([])
    expect(validation.ok).toBe(true)
    const types = events.map((event) => event.type)
    expect(types.at(-1)).toBe('session_ended')
    const cancelled = events.filter(
      (event): event is Extract<LifecycleV2Event, { type: 'turn_completed' }> =>
        event.type === 'turn_completed',
    )
    expect(cancelled.map((event) => [event.turnId, event.outcome])).toEqual([
      ['t-1', 'cancelled'],
      ['t-2', 'cancelled'],
    ])
    expect(reduceLifecycleV2(events).state).toBe('idle')
    expect(authority.snapshot()).toEqual({
      type: 'lifecycle_snapshot',
      schema_version: 2,
      seq: events[events.length - 1]!.seq,
      sessionId: 's-1',
      state: 'idle',
    })
  })

  test('one admission blocker per failure and recovery clears it', () => {
    const events: LifecycleV2Event[] = []
    const authority = createLifecycleV2Authority({
      sessionId: 's-1',
      sink: (event) => events.push(event),
      now: makeClock(),
    })
    authority.publish({ type: 'session_started', cwd: '/repo' })
    authority.publish({ type: 'session_ready' })
    expect(
      authority.publish({ type: 'hours_paywall', reason: 'rate_limited' }),
    ).toBe(true)
    expect(
      authority.publish({ type: 'admission_error', code: 'start_error' }),
    ).toBe(false)
    expect(authority.publish({ type: 'released_session' })).toBe(false)
    expect(authority.snapshot().state).toBe('blocked_hours_paywall')
    expect(authority.publish({ type: 'prompt_accepted', turnId: 't-1' })).toBe(
      true,
    )
    expect(authority.snapshot().state).toBe('working')
    expect(authority.publish({ type: 'released_session' })).toBe(true)
    expect(authority.snapshot().state).toBe('blocked_released_session')
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('rejects admission blockers before session_ready', () => {
    const events: LifecycleV2Event[] = []
    const authority = createLifecycleV2Authority({
      sessionId: 's-1',
      sink: (event) => events.push(event),
      now: makeClock(),
    })
    authority.publish({ type: 'session_started', cwd: '/repo' })
    expect(
      authority.publish({ type: 'hours_paywall', reason: 'rate_limited' }),
    ).toBe(false)
    expect(events.map((event) => event.type)).toEqual(['session_started'])
    expect(authority.publish({ type: 'session_ready' })).toBe(true)
    expect(
      authority.publish({ type: 'hours_paywall', reason: 'rate_limited' }),
    ).toBe(true)
    expect(authority.snapshot().state).toBe('blocked_hours_paywall')
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('rejects an empty sessionId at construction', () => {
    expect(() => createLifecycleV2Authority({ sessionId: '' })).toThrow(
      'non-empty sessionId',
    )
  })

  test('a late subscriber gets an atomic snapshot and only newer events', () => {
    const events: LifecycleV2Event[] = []
    const authority = createLifecycleV2Authority({
      sessionId: 's-1',
      sink: (event) => events.push(event),
      now: makeClock(),
    })
    authority.publish({ type: 'session_started', cwd: '/repo' })
    authority.publish({ type: 'session_ready' })
    authority.publish({ type: 'prompt_accepted', turnId: 't-1' })
    authority.publish({ type: 'turn_started', turnId: 't-1' })
    const late: LifecycleV2Event[] = []
    const snapshot = authority.subscribeWithSnapshot((event) =>
      late.push(event),
    )
    expect(snapshot).toEqual({
      type: 'lifecycle_snapshot',
      schema_version: 2,
      seq: events[events.length - 1]!.seq,
      sessionId: 's-1',
      state: 'working',
    })
    authority.publish({
      type: 'turn_completed',
      turnId: 't-1',
      outcome: 'done',
    })
    authority.publish({ type: 'session_ended', reason: 'unmount' })
    expect(late.length).toBeGreaterThan(0)
    expect(late[0]!.seq).toBe(snapshot.seq + 1)
    expect(late).toEqual(events.slice(snapshot.seq))
    const combined = [...events.slice(0, snapshot.seq), ...late]
    expect(validateLifecycleV2Stream(combined).ok).toBe(true)
  })

  test('subscribe receives events and unsubscribe stops delivery', () => {
    const authority = createLifecycleV2Authority({
      sessionId: 's-1',
      now: makeClock(),
    })
    const seen: LifecycleV2Event[] = []
    const unsubscribe = authority.subscribe((event) => seen.push(event))
    authority.publish({ type: 'session_started', cwd: '/repo' })
    authority.publish({ type: 'session_ready' })
    unsubscribe()
    authority.publish({ type: 'prompt_accepted', turnId: 't-1' })
    expect(seen.map((event) => event.type)).toEqual([
      'session_started',
      'session_ready',
      'state_changed',
    ])
  })
})
