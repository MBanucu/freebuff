import { beforeEach, describe, expect, test } from 'bun:test'

import { syncAdmissionBlocker } from './admission-blockers'
import { createSessionFactsWire } from './session-facts'
import {
  publishPromptAccepted,
  publishPromptQueued,
  resetTurnEventTrackingForTests,
} from './turn-events'
import { resetLifecycleV2SessionForTests } from './v2-session'
import { validateLifecycleV2Stream, type LifecycleV2Event } from './v2'

const baseTs = 1_766_400_000_000

function clock(): () => number {
  let tick = 0
  return () => baseTs + tick++ * 100
}

function types(events: LifecycleV2Event[]): string[] {
  return events.map((event) => event.type)
}

beforeEach(() => {
  resetTurnEventTrackingForTests()
  resetLifecycleV2SessionForTests()
})

describe('v2 session facts', () => {
  test('Freebuff session end then rejoin in the same chat starts a fresh stream', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = {
      sessionId: 's-1',
      chatSurfaceActive: true,
      cwd: '/repo',
      model: 'free-model',
    }

    wire.observe({ ...base, status: undefined })
    expect(types(events)).toContain('session_started')
    expect(types(events)).toContain('session_ready')
    expect(wire.isActive()).toBe(true)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)

    // Active status and a model change do not repeat session_started.
    const beforeActive = events.length
    wire.observe({ ...base, status: 'active', model: 'other-model' })
    expect(
      types(events.slice(beforeActive)).filter(
        (type) => type === 'session_started',
      ),
    ).toEqual([])

    // Freebuff session ends: v2 stream gets session_ended and goes inactive.
    wire.observe({ ...base, status: 'expired' })
    const firstStream = events.slice()
    expect(firstStream.at(-1)?.type).toBe('session_ended')
    expect(validateLifecycleV2Stream(firstStream).ok).toBe(true)
    expect(wire.isActive()).toBe(false)

    // Non-active pulses in the same chat do not restart the stream.
    const endedCount = events.length
    wire.observe({ ...base, status: 'expired' })
    expect(events.length).toBe(endedCount)

    // Rejoin in the same chat: fresh stream, seq 1, session_started then ready.
    wire.observe({ ...base, status: 'active' })
    const secondStream = events.slice(endedCount)
    expect(secondStream[0]?.seq).toBe(1)
    expect(secondStream[0]?.type).toBe('session_started')
    expect(secondStream[0]?.sessionId).toBe('s-1')
    expect(types(secondStream)).toContain('session_ready')
    expect(wire.isActive()).toBe(true)
    expect(validateLifecycleV2Stream(secondStream).ok).toBe(true)

    // Turn events publish on the new stream after rejoin.
    expect(publishPromptAccepted('turn-after-rejoin')).toBe(true)
    expect(
      events.some(
        (event) =>
          event.type === 'prompt_accepted' &&
          event.turnId === 'turn-after-rejoin',
      ),
    ).toBe(true)
    expect(validateLifecycleV2Stream(events.slice(endedCount)).ok).toBe(true)
  })

  test('a chat switch ends the previous stream and starts a new one at seq 1', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = { status: undefined, chatSurfaceActive: true, cwd: '/repo' }
    wire.observe({ ...base, sessionId: 's-1' })
    expect(publishPromptAccepted('turn-1')).toBe(true)
    expect(publishPromptQueued('turn-1')).toBe(true)

    wire.observe({ ...base, sessionId: 's-2' })
    const endIndex = events.findIndex(
      (event) => event.type === 'session_ended' && event.sessionId === 's-1',
    )
    expect(endIndex).toBeGreaterThan(-1)
    const firstStream = events.slice(0, endIndex + 1)
    const secondStream = events.slice(endIndex + 1)
    expect(firstStream.at(-1)?.type).toBe('session_ended')
    expect(firstStream.at(-1)?.sessionId).toBe('s-1')
    // Open queued turn on the old stream completes as cancelled before the end.
    expect(
      firstStream.some(
        (event) =>
          event.type === 'turn_completed' &&
          event.turnId === 'turn-1' &&
          event.outcome === 'cancelled',
      ),
    ).toBe(true)
    expect(secondStream[0]?.seq).toBe(1)
    expect(secondStream[0]?.type).toBe('session_started')
    expect(secondStream[0]?.sessionId).toBe('s-2')
    expect(types(secondStream)).toContain('session_ready')
    expect(validateLifecycleV2Stream(firstStream).ok).toBe(true)
    expect(validateLifecycleV2Stream(secondStream).ok).toBe(true)
  })

  test('released-session modal after a status end keeps a blocked stream then ends with session_released', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = {
      sessionId: 's-1',
      chatSurfaceActive: true,
      cwd: '/repo',
    }

    // Ready, active v2 session, then the poll ends it with no reason.
    wire.observe({ ...base, status: undefined })
    wire.observe({ ...base, status: 'active' })
    wire.observe({ ...base, status: 'ended' })
    expect(events.at(-1)).toMatchObject({
      type: 'session_ended',
      reason: 'status_ended',
      status: 'ended',
    })
    expect(wire.isActive()).toBe(false)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)

    // The next admission returns purchase_claim_released: the modal opens a
    // fresh stream that stays blocked through the modal.
    const releaseStart = events.length
    wire.observe({ ...base, status: 'none', releasedSession: true })
    const blocker = syncAdmissionBlocker(null, 'purchase_claim_released')
    expect(blocker).toEqual({ type: 'released_session' })
    const modalEvents = events.slice(releaseStart)
    expect(modalEvents.map((event) => event.type)).toEqual([
      'session_started',
      'session_ready',
      'state_changed',
      'released_session',
      'state_changed',
    ])
    expect(modalEvents.at(-1)).toMatchObject({
      type: 'state_changed',
      state: 'blocked_released_session',
    })
    expect(wire.isActive()).toBe(true)
    expect(validateLifecycleV2Stream(modalEvents).ok).toBe(true)

    // Modal dismissed/retried: the stream ends terminally with session_released.
    wire.observe({ ...base, status: 'none', releasedSession: false })
    expect(syncAdmissionBlocker(blocker, undefined)).toBeNull()
    const releaseStream = events.slice(releaseStart)
    expect(releaseStream.at(-1)).toMatchObject({
      type: 'session_ended',
      reason: 'session_released',
    })
    expect(
      releaseStream.filter((event) => event.type === 'session_ended'),
    ).toHaveLength(1)
    const count = events.length
    wire.observe({ ...base, status: 'none', releasedSession: false })
    expect(events.length).toBe(count)
    expect(wire.isActive()).toBe(false)
    expect(validateLifecycleV2Stream(releaseStream).ok).toBe(true)
  })

  test('unmount ends the active stream once', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    wire.observe({
      sessionId: 's-1',
      status: undefined,
      chatSurfaceActive: true,
      cwd: '/repo',
    })
    wire.end()
    wire.end()
    expect(types(events).filter((type) => type === 'session_ended')).toEqual([
      'session_ended',
    ])
    expect(wire.isActive()).toBe(false)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })
})
