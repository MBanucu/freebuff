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
    state: string | null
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

const fixturePath = join(import.meta.dir, 'fixtures', 'lifecycle-v2.golden.json')
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as GoldenFixture

const expectedSequences = [
  'queueing',
  'paywall',
  'modal_block',
  'release',
  'retry',
  'cancellation',
  'cancellation_while_blocked',
  'session_end',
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
      'sha256:' + createHash('sha256').update(JSON.stringify(body)).digest('hex')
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

  test.each(expectedSequences)('%s replays to its expected projection', (name) => {
    const sequence = fixture.sequences[name]
    expect(sequence).toBeDefined()
    if (!sequence) return
    for (const event of sequence.events) {
      expect(isLifecycleV2Event(event)).toBe(true)
    }
    const projection = reduceLifecycleV2(sequence.events)
    expect(projection.state ?? 'null').toBe(sequence.expected_final_state)
    const lastSeq = sequence.events[sequence.events.length - 1]?.seq ?? 0
    expect(lifecycleV2Snapshot(projection, lastSeq)).toEqual(sequence.final_snapshot)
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
    ['missing sessionId', { schema_version: 2, seq: 1, ts: 1, type: 'session_ready' }],
    ['unknown type', { ...base, type: 'turn_finished', turnId: 't-1' }],
    ['invalid kind', { ...base, type: 'turn_blocked', turnId: 't-1', kind: 'other' }],
    [
      'invalid outcome',
      { ...base, type: 'turn_completed', turnId: 't-1', outcome: 'timeout' },
    ],
    ['invalid state', { ...base, type: 'state_changed', state: 'queued' }],
    ['missing turnId', { ...base, type: 'turn_started' }],
  ])('rejects %s', (_label, value) => {
    expect(isLifecycleV2Event(value)).toBe(false)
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
    const stateIdle = events.find((event) => event.type === 'state_changed' && event.state === 'idle')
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
    if (!working || working.type !== 'state_changed') throw new Error('fixture lacks working')
    working.state = 'blocked'
    expect(validateLifecycleV2Stream(events).ok).toBe(false)
  })

  test('rejects a missing state_changed after a transition', () => {
    const events = cloneEvents(valid).filter(
      (event) => !(event.type === 'state_changed' && event.state === 'blocked'),
    )
    events.forEach((event, index) => {
      event.seq = index + 1
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(false)
  })

  test('rejects an event after session_ended', () => {
    const events = cloneEvents(valid)
    const ended = events[events.length - 1]
    if (!ended || ended.type !== 'session_ended') throw new Error('fixture must end with session_ended')
    events.push({ ...ended, seq: ended.seq + 1 })
    expect(validateLifecycleV2Stream(events).ok).toBe(false)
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
    expect(projection.state).toBe('blocked')
  })

  test('state_changed is never a fact input', () => {
    const events = fixture.sequences.modal_block?.events ?? []
    const cleaned = events.filter((event) => event.type !== 'state_changed')
    expect(reduceLifecycleV2(cleaned)).toEqual(reduceLifecycleV2(events))
  })
})
