import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  applyLifecycleV2Event,
  initialLifecycleV2Projection,
  isLifecycleV2Event,
  LIFECYCLE_SCHEMA_VERSION,
  lifecycleV2Snapshot,
  reduceLifecycleV2,
  validateLifecycleV2Stream,
  type LifecycleV2Event,
  type V2State,
} from './v2'

interface GoldenSequence {
  description: string
  events: LifecycleV2Event[]
  expected_final_state: string
  final_snapshot: {
    type: 'lifecycle_snapshot'
    schema_version: 2
    seq: number
    sessionId: string
    state: V2State | null
    model?: string
  }
}

interface GoldenFixture {
  schema_version: number
  fixture_revision: number
  checksum: string
  invariants: string[]
  state_precedence: string[]
  sequences: Record<string, GoldenSequence>
}

const fixturePath = join(
  import.meta.dir,
  'fixtures',
  'lifecycle-v2.golden.json',
)
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as GoldenFixture

const expectedSequences = [
  'queueing',
  'paywall',
  'modal_block',
  'release',
  'taken_over',
  'retry',
  'cancellation',
  'cancellation_while_blocked',
  'queued_cancel',
  'session_end',
  'purchase_in_use',
]

function cloneEvents(events: LifecycleV2Event[]): LifecycleV2Event[] {
  return JSON.parse(JSON.stringify(events)) as LifecycleV2Event[]
}

const base = {
  schema_version: 2 as const,
  seq: 1,
  ts: 1_766_400_000_000,
  sessionId: 's-1',
}

describe('v2 golden fixture', () => {
  test('carries schema version 2 and a matching checksum', () => {
    expect(fixture.schema_version).toBe(LIFECYCLE_SCHEMA_VERSION)
    expect(fixture.fixture_revision).toBeGreaterThanOrEqual(1)
    const { checksum, ...body } = fixture
    const expected =
      'sha256:' +
      createHash('sha256').update(JSON.stringify(body)).digest('hex')
    expect(checksum).toBe(expected)
  })

  test('contains every required golden sequence', () => {
    for (const name of expectedSequences) {
      expect(fixture.sequences[name]).toBeDefined()
      expect(fixture.sequences[name]?.events.length).toBeGreaterThan(0)
    }
  })

  test.each(expectedSequences)('%s satisfies the stream invariants', (name) => {
    const sequence = fixture.sequences[name]
    expect(sequence).toBeDefined()
    if (!sequence) return
    const validation = validateLifecycleV2Stream(sequence.events)
    expect(validation.errors).toEqual([])
    expect(validation.ok).toBe(true)
  })

  test.each(expectedSequences)(
    '%s replays to its expected projection',
    (name) => {
      const sequence = fixture.sequences[name]
      expect(sequence).toBeDefined()
      if (!sequence) return
      for (const event of sequence.events) {
        expect(isLifecycleV2Event(event)).toBe(true)
      }
      const projection = reduceLifecycleV2(sequence.events)
      expect(projection.state ?? 'null').toBe(sequence.expected_final_state)
      const lastSeq = sequence.events[sequence.events.length - 1]?.seq ?? 0
      expect(lifecycleV2Snapshot(projection, lastSeq)).toEqual(
        sequence.final_snapshot,
      )
    },
  )

  test('snapshot carries session_started model only when known', () => {
    const id = { ...base, sessionId: 's-1' }
    const withModel = reduceLifecycleV2([
      { ...id, type: 'session_started', cwd: '/repo', model: 'm-1' },
      { ...id, seq: 2, type: 'session_ready' },
      { ...id, seq: 3, type: 'state_changed', state: 'idle' },
    ])
    expect(lifecycleV2Snapshot(withModel, 3)).toEqual({
      type: 'lifecycle_snapshot',
      schema_version: 2,
      seq: 3,
      sessionId: 's-1',
      state: 'idle',
      model: 'm-1',
    })

    const withoutModel = reduceLifecycleV2([
      { ...id, type: 'session_started', cwd: '/repo' },
      { ...id, seq: 2, type: 'session_ready' },
      { ...id, seq: 3, type: 'state_changed', state: 'idle' },
    ])
    const snapshot = lifecycleV2Snapshot(withoutModel, 3)
    expect(snapshot).toEqual({
      type: 'lifecycle_snapshot',
      schema_version: 2,
      seq: 3,
      sessionId: 's-1',
      state: 'idle',
    })
    expect('model' in snapshot).toBe(false)
  })

  test('a snapshot resumes from seq + 1 without a gap', () => {
    const sequence = fixture.sequences.queueing
    expect(sequence).toBeDefined()
    if (!sequence) return
    const events = sequence.events
    const split = events.findIndex((event) => event.type === 'turn_completed')
    expect(split).toBeGreaterThan(0)
    const prefix = events.slice(0, split)
    const rest = events.slice(split)
    const projectionAtSplit = reduceLifecycleV2(prefix)
    const snapshot = lifecycleV2Snapshot(
      projectionAtSplit,
      prefix[prefix.length - 1]?.seq ?? 0,
    )
    expect(rest[0]?.seq).toBe(snapshot.seq + 1)
    const resumed = reduceLifecycleV2(rest, projectionAtSplit)
    expect(resumed).toEqual(reduceLifecycleV2(events))
  })
})

describe('isLifecycleV2Event', () => {
  test('accepts every event in the golden fixture', () => {
    for (const name of expectedSequences) {
      for (const event of fixture.sequences[name]?.events ?? []) {
        expect(isLifecycleV2Event(event)).toBe(true)
      }
    }
  })

  test.each([
    ['null', null],
    ['a string', 'session_ready'],
    ['an array', []],
    [
      'missing schema_version',
      { seq: 1, ts: 1, sessionId: 's-1', type: 'session_ready' },
    ],
    ['schema_version 1', { ...base, schema_version: 1, type: 'session_ready' }],
    ['empty sessionId', { ...base, sessionId: '', type: 'session_ready' }],
    [
      'missing sessionId',
      { schema_version: 2, seq: 1, ts: 1, type: 'session_ready' },
    ],
    ['unknown type', { ...base, type: 'turn_finished', turnId: 't-1' }],
    [
      'invalid kind',
      { ...base, type: 'turn_blocked', turnId: 't-1', kind: 'other' },
    ],
    [
      'invalid outcome',
      { ...base, type: 'turn_completed', turnId: 't-1', outcome: 'timeout' },
    ],
    ['invalid state', { ...base, type: 'state_changed', state: 'queued' }],
    ['missing turnId', { ...base, type: 'turn_started' }],
  ])('rejects %s', (_label, value) => {
    expect(isLifecycleV2Event(value)).toBe(false)
  })

  test('accepts purchase_in_use', () => {
    expect(
      isLifecycleV2Event({
        ...base,
        type: 'purchase_in_use',
      }),
    ).toBe(true)
  })
})

describe('validateLifecycleV2Stream', () => {
  const valid = fixture.sequences.modal_block?.events ?? []

  test('rejects a seq gap', () => {
    const events = cloneEvents(valid)
    if (events[2]) events[2].seq = 9
    expect(validateLifecycleV2Stream(events).ok).toBe(false)
  })

  test('rejects a duplicate turn_completed', () => {
    const events = cloneEvents(valid)
    const completed = events.find((event) => event.type === 'turn_completed')
    const stateIdle = events.find(
      (event) => event.type === 'state_changed' && event.state === 'idle',
    )
    if (!completed) throw new Error('fixture lacks turn_completed')
    const duplicate = {
      ...completed,
      seq: events[events.length - 1]!.seq + 1,
    }
    events.splice(events.length - 1, 0, duplicate, stateIdle!)
    expect(validateLifecycleV2Stream(events).ok).toBe(false)
  })

  test('rejects a state_changed that disagrees with the projection', () => {
    const events = cloneEvents(valid)
    const working = events.find(
      (event) => event.type === 'state_changed' && event.state === 'working',
    )
    if (!working || working.type !== 'state_changed')
      throw new Error('fixture lacks working')
    working.state = 'idle'
    expect(validateLifecycleV2Stream(events).ok).toBe(false)
  })

  test('rejects a missing state_changed after a transition', () => {
    const events = cloneEvents(valid).filter(
      (event) =>
        !(
          event.type === 'state_changed' && event.state === 'blocked_permission'
        ),
    )
    events.forEach((event, index) => {
      event.seq = index + 1
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(false)
  })

  test('rejects an event after session_ended', () => {
    const events = cloneEvents(valid)
    const ended = events[events.length - 1]
    if (!ended || ended.type !== 'session_ended')
      throw new Error('fixture must end with session_ended')
    events.push({ ...ended, seq: ended.seq + 1 })
    expect(validateLifecycleV2Stream(events).ok).toBe(false)
  })

  test('rejects prompt_accepted before session_ready', () => {
    const id = 's-1'
    const events: LifecycleV2Event[] = [
      {
        schema_version: 2,
        seq: 1,
        ts: 1,
        sessionId: id,
        type: 'session_started',
        cwd: '/repo',
      },
      {
        schema_version: 2,
        seq: 2,
        ts: 2,
        sessionId: id,
        type: 'prompt_accepted',
        turnId: 't-1',
      },
      {
        schema_version: 2,
        seq: 3,
        ts: 3,
        sessionId: id,
        type: 'state_changed',
        state: 'working',
      },
      {
        schema_version: 2,
        seq: 4,
        ts: 4,
        sessionId: id,
        type: 'turn_started',
        turnId: 't-1',
      },
      {
        schema_version: 2,
        seq: 5,
        ts: 5,
        sessionId: id,
        type: 'turn_completed',
        turnId: 't-1',
        outcome: 'done',
      },
      {
        schema_version: 2,
        seq: 6,
        ts: 6,
        sessionId: id,
        type: 'state_changed',
        state: 'idle',
      },
      {
        schema_version: 2,
        seq: 7,
        ts: 7,
        sessionId: id,
        type: 'session_ready',
      },
    ]
    const validation = validateLifecycleV2Stream(events)
    expect(validation.ok).toBe(false)
  })

  test('rejects a second session_started', () => {
    const events = cloneEvents(valid)
    const started = events[0]
    if (!started || started.type !== 'session_started') {
      throw new Error('fixture must start with session_started')
    }
    events.splice(events.length - 1, 0, {
      ...started,
      seq: events[events.length - 1]!.seq + 1,
    })
    events.forEach((event, index) => {
      event.seq = index + 1
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(false)
  })

  test('rejects duplicate prompt_queued for one turn', () => {
    const events = cloneEvents(fixture.sequences.queueing?.events ?? [])
    const queuedIndex = events.findIndex(
      (event) => event.type === 'prompt_queued',
    )
    if (queuedIndex < 0) throw new Error('fixture lacks prompt_queued')
    const queued = events[queuedIndex]
    if (!queued) throw new Error('fixture lacks prompt_queued')
    events.splice(queuedIndex + 1, 0, { ...queued })
    events.forEach((event, index) => {
      event.seq = index + 1
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(false)
  })

  test('keeps state blocked while any turn is blocked', () => {
    const id = 's-1'
    const events: LifecycleV2Event[] = [
      {
        schema_version: 2,
        seq: 1,
        ts: 1,
        sessionId: id,
        type: 'session_started',
        cwd: '/repo',
      },
      {
        schema_version: 2,
        seq: 2,
        ts: 2,
        sessionId: id,
        type: 'session_ready',
      },
      {
        schema_version: 2,
        seq: 3,
        ts: 3,
        sessionId: id,
        type: 'state_changed',
        state: 'idle',
      },
      {
        schema_version: 2,
        seq: 4,
        ts: 4,
        sessionId: id,
        type: 'prompt_accepted',
        turnId: 't-1',
      },
      {
        schema_version: 2,
        seq: 5,
        ts: 5,
        sessionId: id,
        type: 'state_changed',
        state: 'working',
      },
      {
        schema_version: 2,
        seq: 6,
        ts: 6,
        sessionId: id,
        type: 'turn_started',
        turnId: 't-1',
      },
      {
        schema_version: 2,
        seq: 7,
        ts: 7,
        sessionId: id,
        type: 'turn_blocked',
        turnId: 't-1',
        kind: 'permission',
      },
      {
        schema_version: 2,
        seq: 8,
        ts: 8,
        sessionId: id,
        type: 'state_changed',
        state: 'blocked_permission',
      },
      {
        schema_version: 2,
        seq: 9,
        ts: 9,
        sessionId: id,
        type: 'prompt_accepted',
        turnId: 't-2',
      },
      {
        schema_version: 2,
        seq: 10,
        ts: 10,
        sessionId: id,
        type: 'turn_started',
        turnId: 't-2',
      },
      {
        schema_version: 2,
        seq: 11,
        ts: 11,
        sessionId: id,
        type: 'turn_blocked',
        turnId: 't-2',
        kind: 'question',
      },
      {
        schema_version: 2,
        seq: 12,
        ts: 12,
        sessionId: id,
        type: 'turn_resumed',
        turnId: 't-2',
      },
      {
        schema_version: 2,
        seq: 13,
        ts: 13,
        sessionId: id,
        type: 'turn_resumed',
        turnId: 't-1',
      },
      {
        schema_version: 2,
        seq: 14,
        ts: 14,
        sessionId: id,
        type: 'state_changed',
        state: 'working',
      },
      {
        schema_version: 2,
        seq: 15,
        ts: 15,
        sessionId: id,
        type: 'turn_completed',
        turnId: 't-1',
        outcome: 'done',
      },
      {
        schema_version: 2,
        seq: 16,
        ts: 16,
        sessionId: id,
        type: 'turn_completed',
        turnId: 't-2',
        outcome: 'done',
      },
      {
        schema_version: 2,
        seq: 17,
        ts: 17,
        sessionId: id,
        type: 'state_changed',
        state: 'idle',
      },
      {
        schema_version: 2,
        seq: 18,
        ts: 18,
        sessionId: id,
        type: 'session_ended',
        reason: 'unmount',
      },
    ]
    const validation = validateLifecycleV2Stream(events)
    expect(validation.errors).toEqual([])
    expect(validation.ok).toBe(true)
    // After resuming t-2, t-1 is still blocked, so the projection is blocked.
    const stillBlocked = reduceLifecycleV2(events.slice(0, 12))
    expect(stillBlocked.blockedTurnIds).toEqual(['t-1'])
    expect(stillBlocked.state).toBe('blocked_permission')
    const bothResumed = reduceLifecycleV2(events.slice(0, 13))
    expect(bothResumed.blockedTurnIds).toEqual([])
    expect(bothResumed.state).toBe('working')
    expect(reduceLifecycleV2(events).state).toBe('idle')
  })

  test('allows a blocked turn to complete with cancelled but not done', () => {
    const cancelled = fixture.sequences.cancellation_while_blocked
    expect(cancelled).toBeDefined()
    if (!cancelled) return
    expect(validateLifecycleV2Stream(cancelled.events).ok).toBe(true)

    const events = cloneEvents(cancelled.events)
    const completed = events.find((event) => event.type === 'turn_completed')
    if (!completed || completed.type !== 'turn_completed') {
      throw new Error('fixture lacks turn_completed')
    }
    completed.outcome = 'done'
    expect(validateLifecycleV2Stream(events).ok).toBe(false)
  })
})

describe('applyLifecycleV2Event', () => {
  test('blocked takes precedence over working', () => {
    let projection = initialLifecycleV2Projection()
    const events: LifecycleV2Event[] = [
      { ...base, seq: 1, type: 'session_started', cwd: '/repo' },
      { ...base, seq: 2, type: 'session_ready' },
      { ...base, seq: 3, type: 'prompt_accepted', turnId: 't-1' },
      { ...base, seq: 4, type: 'released_session' },
    ]
    for (const event of events) {
      projection = applyLifecycleV2Event(projection, event).projection
    }
    expect(projection.openTurnIds).toEqual(['t-1'])
    expect(projection.state).toBe('blocked_released_session')
  })

  test('session_taken_over derives its own blocked state', () => {
    const id = { ...base, sessionId: 's-1' }
    const projection = reduceLifecycleV2([
      { ...id, type: 'session_started', cwd: '/repo' },
      { ...id, seq: 2, type: 'session_ready' },
      { ...id, seq: 3, type: 'session_taken_over' },
    ])
    expect(projection.admissionBlocker).toBe('session_taken_over')
    expect(projection.state).toBe('blocked_session_taken_over')
  })

  test('purchase_in_use derives blocked_purchase_in_use state', () => {
    const id = { ...base, sessionId: 's-1' }
    const projection = reduceLifecycleV2([
      { ...id, type: 'session_started', cwd: '/repo' },
      { ...id, seq: 2, type: 'session_ready' },
      { ...id, seq: 3, type: 'purchase_in_use' },
    ])
    expect(projection.admissionBlocker).toBe('purchase_in_use')
    expect(projection.state).toBe('blocked_purchase_in_use')
  })

  test('admission_dismissed clears purchase_in_use blocker', () => {
    const id = { ...base, sessionId: 's-1' }
    const projection = reduceLifecycleV2([
      { ...id, type: 'session_started', cwd: '/repo' },
      { ...id, seq: 2, type: 'session_ready' },
      { ...id, seq: 3, type: 'purchase_in_use' },
      { ...id, seq: 4, type: 'admission_dismissed' },
    ])
    expect(projection.admissionBlocker).toBeNull()
    expect(projection.state).toBe('idle')
  })

  test('state_changed is never a fact input', () => {
    const events = fixture.sequences.modal_block?.events ?? []
    const cleaned = events.filter((event) => event.type !== 'state_changed')
    expect(reduceLifecycleV2(cleaned)).toEqual(reduceLifecycleV2(events))
  })
})
