import { describe, expect, test } from 'bun:test'

import { isLifecycleEvent, serializeLifecycleEvent } from './events'
import type { LifecycleEvent } from './events'

const base = { seq: 1, ts: 1_766_300_000_000 }

const validEvents: LifecycleEvent[] = [
  {
    ...base,
    type: 'session_started',
    sessionId: 's-1',
    cwd: '/repo',
  },
  {
    ...base,
    type: 'session_started',
    sessionId: '2026-12-24T19-17-26.360Z',
    cwd: '/repo',
    model: 'm-9a7e098cc1',
  },
  { ...base, type: 'session_ready', sessionId: 's-1' },
  { ...base, type: 'session_ended', sessionId: 's-1', reason: 'user_exit' },
  { ...base, type: 'session_ended', sessionId: 's-1' },
  { ...base, type: 'prompt_accepted', turnId: 't-1' },
  { ...base, type: 'turn_started', turnId: 't-1' },
  { ...base, type: 'turn_blocked', turnId: 't-1', kind: 'question' },
  { ...base, type: 'turn_blocked', turnId: 't-1', kind: 'permission' },
  { ...base, type: 'turn_blocked', turnId: 't-1', kind: 'auth' },
  { ...base, type: 'turn_resumed', turnId: 't-1' },
  { ...base, type: 'turn_completed', turnId: 't-1', outcome: 'done' },
  { ...base, type: 'turn_completed', turnId: 't-1', outcome: 'error' },
  { ...base, type: 'turn_completed', turnId: 't-1', outcome: 'cancelled' },
  { ...base, type: 'state_changed', state: 'idle' },
  { ...base, type: 'state_changed', state: 'working' },
  { ...base, type: 'state_changed', state: 'blocked' },
]

describe('isLifecycleEvent', () => {
  test('accepts every event type and payload variant', () => {
    for (const event of validEvents) {
      expect(isLifecycleEvent(event)).toBe(true)
    }
  })

  test.each([
    ['null', null],
    ['a string', 'session_ready'],
    ['an array', []],
    ['a missing type', { ...base }],
    ['an unknown type', { ...base, type: 'turn_finished', turnId: 't-1' }],
    ['seq 0', { ...base, seq: 0, type: 'session_ready', sessionId: 's-1' }],
    [
      'fractional seq',
      { ...base, seq: 1.5, type: 'session_ready', sessionId: 's-1' },
    ],
    [
      'string seq',
      { ...base, seq: '1', type: 'session_ready', sessionId: 's-1' },
    ],
    [
      'negative ts',
      { ...base, ts: -1, type: 'session_ready', sessionId: 's-1' },
    ],
    [
      'non-finite ts',
      { ...base, ts: Number.NaN, type: 'session_ready', sessionId: 's-1' },
    ],
    ['missing sessionId', { ...base, type: 'session_ready' }],
    ['missing cwd', { ...base, type: 'session_started', sessionId: 's-1' }],
    [
      'non-string model',
      {
        ...base,
        type: 'session_started',
        sessionId: 's-1',
        cwd: '/repo',
        model: 3,
      },
    ],
    [
      'non-string reason',
      { ...base, type: 'session_ended', sessionId: 's-1', reason: 3 },
    ],
    [
      'null reason',
      { ...base, type: 'session_ended', sessionId: 's-1', reason: null },
    ],
    ['missing turnId', { ...base, type: 'prompt_accepted' }],
    [
      'unknown block kind',
      { ...base, type: 'turn_blocked', turnId: 't-1', kind: 'network' },
    ],
    [
      'unknown outcome',
      { ...base, type: 'turn_completed', turnId: 't-1', outcome: 'stopped' },
    ],
    ['unknown state', { ...base, type: 'state_changed', state: 'thinking' }],
  ])('rejects %s', (_name, value) => {
    expect(isLifecycleEvent(value)).toBe(false)
  })
})

describe('serializeLifecycleEvent', () => {
  test('writes one NDJSON line that parses back to the same event', () => {
    for (const event of validEvents) {
      const line = serializeLifecycleEvent(event)
      expect(line.endsWith('\n')).toBe(true)
      expect(line.indexOf('\n')).toBe(line.length - 1)
      expect(JSON.parse(line)).toEqual(event)
      expect(isLifecycleEvent(JSON.parse(line))).toBe(true)
    }
  })

  test('escapes newlines inside payload strings so the line stays one line', () => {
    const event: LifecycleEvent = {
      ...base,
      type: 'session_started',
      sessionId: 's-1',
      cwd: '/repo\nline2',
    }
    const line = serializeLifecycleEvent(event)
    expect(line.indexOf('\n')).toBe(line.length - 1)
    expect(JSON.parse(line)).toEqual(event)
  })
})
