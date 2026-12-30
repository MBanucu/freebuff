import { beforeEach, describe, expect, test } from 'bun:test'

import {
  admissionBlockerForStatus,
  publishAdmissionBlocker,
  syncAdmissionBlocker,
} from './admission-blockers'
import { createSessionFactsWire } from './session-facts'
import {
  publishPromptAccepted,
  publishPromptQueued,
  resetTurnEventTrackingForTests,
} from './turn-events'
import {
  currentLifecycleV2Session,
  resetLifecycleV2SessionForTests,
} from './v2-session'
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

  test('active session superseded publishes session_taken_over before ending the stream', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = { sessionId: 's-1', chatSurfaceActive: true, cwd: '/repo' }
    wire.observe({ ...base, status: undefined })
    wire.observe({ ...base, status: 'active' })
    wire.observe({ ...base, status: 'superseded' })

    expect(types(events)).toEqual([
      'session_started',
      'session_ready',
      'state_changed',
      'session_taken_over',
      'state_changed',
      'session_ended',
    ])
    expect(events[4]).toMatchObject({
      type: 'state_changed',
      state: 'blocked_session_taken_over',
    })
    expect(events.at(-1)).toMatchObject({
      type: 'session_ended',
      reason: 'status_other',
      status: 'superseded',
    })
    expect(wire.isActive()).toBe(false)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a gate-published session_taken_over is not duplicated when status becomes superseded', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = { sessionId: 's-1', chatSurfaceActive: true, cwd: '/repo' }
    wire.observe({ ...base, status: undefined })
    wire.observe({ ...base, status: 'active' })
    // The 409 session_superseded/taken_over gate already reported the blocker.
    expect(
      publishAdmissionBlocker(admissionBlockerForStatus('superseded')),
    ).toBe(true)
    wire.observe({ ...base, status: 'superseded' })

    expect(
      types(events).filter((type) => type === 'session_taken_over'),
    ).toEqual(['session_taken_over'])
    expect(
      events.filter(
        (event) =>
          event.type === 'state_changed' &&
          event.state === 'blocked_session_taken_over',
      ),
    ).toHaveLength(1)
    expect(types(events).filter((type) => type === 'session_ended')).toEqual([
      'session_ended',
    ])
    expect(events.at(-1)).toMatchObject({
      type: 'session_ended',
      reason: 'status_other',
      status: 'superseded',
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('startup superseded status emits session_taken_over on a fresh stream', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = { sessionId: 's-1', chatSurfaceActive: true, cwd: '/repo' }
    wire.observe({ ...base, status: 'superseded' })
    expect(types(events)).toEqual([
      'session_started',
      'session_ready',
      'state_changed',
      'session_taken_over',
      'state_changed',
    ])
    expect(events.at(-1)).toMatchObject({
      type: 'state_changed',
      state: 'blocked_session_taken_over',
    })
    expect(wire.isActive()).toBe(true)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)

    // Repeated observations of the same status emit nothing more.
    const count = events.length
    wire.observe({ ...base, status: 'superseded' })
    expect(events.length).toBe(count)

    // Status leaves superseded: the status-derived blocker is dismissed.
    wire.observe({ ...base, status: 'active' })
    expect(types(events)).toContain('admission_dismissed')
    expect(events.at(-1)).toMatchObject({
      type: 'state_changed',
      state: 'idle',
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('superseded after a status end opens a fresh stream and ends on the next status', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = { sessionId: 's-1', chatSurfaceActive: true, cwd: '/repo' }
    wire.observe({ ...base, status: undefined })
    wire.observe({ ...base, status: 'active' })
    wire.observe({ ...base, status: 'ended' })
    expect(wire.isActive()).toBe(false)

    const noticeStart = events.length
    wire.observe({ ...base, status: 'superseded' })
    const noticeEvents = events.slice(noticeStart)
    expect(noticeEvents.map((event) => event.type)).toEqual([
      'session_started',
      'session_ready',
      'state_changed',
      'session_taken_over',
      'state_changed',
    ])
    expect(noticeEvents[0]?.seq).toBe(1)
    expect(noticeEvents.at(-1)).toMatchObject({
      type: 'state_changed',
      state: 'blocked_session_taken_over',
    })
    expect(wire.isActive()).toBe(true)

    // A new active status ends the notice stream and starts a fresh one.
    wire.observe({ ...base, status: 'active' })
    const endIndex = events.findIndex(
      (event, index) => index >= noticeStart && event.type === 'session_ended',
    )
    expect(endIndex).toBeGreaterThan(-1)
    const noticeStream = events.slice(noticeStart, endIndex + 1)
    expect(noticeStream.at(-1)).toMatchObject({
      type: 'session_ended',
      reason: 'status_other',
      status: 'superseded',
    })
    expect(validateLifecycleV2Stream(noticeStream).ok).toBe(true)
    const rejoin = events.slice(endIndex + 1)
    expect(rejoin[0]?.seq).toBe(1)
    expect(rejoin[0]?.type).toBe('session_started')
    expect(rejoin.map((event) => event.type)).toContain('session_ready')
    expect(validateLifecycleV2Stream(rejoin).ok).toBe(true)
  })

  test('active turn keeps the stream open when session status ends mid-turn', () => {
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

    wire.observe({ ...base, status: undefined, turnActive: false })
    wire.observe({ ...base, status: 'active', turnActive: true })
    const beforeEnd = events.length
    // Status leaves active while a turn is still in flight: no session_ended
    // and no turn cancellation; the stream stays active.
    wire.observe({ ...base, status: 'ended', turnActive: true })
    expect(wire.isActive()).toBe(true)
    expect(
      events.slice(beforeEnd).some((event) => event.type === 'session_ended'),
    ).toBe(false)
    expect(
      events
        .slice(beforeEnd)
        .some(
          (event) =>
            event.type === 'turn_completed' &&
            (event as any).outcome === 'cancelled',
        ),
    ).toBe(false)

    // Turn drains while status stays non-active: deferred end fires once.
    wire.observe({ ...base, status: 'ended', turnActive: false })
    expect(wire.isActive()).toBe(false)
    const endEvents = events.filter((event) => event.type === 'session_ended')
    expect(endEvents).toHaveLength(1)
    expect(endEvents[0]).toMatchObject({
      type: 'session_ended',
      reason: 'status_ended',
      status: 'ended',
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('status returning to active cancels a deferred end', () => {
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
    wire.observe({ ...base, status: undefined, turnActive: false })
    wire.observe({ ...base, status: 'active', turnActive: true })
    wire.observe({ ...base, status: 'ended', turnActive: true })
    expect(wire.isActive()).toBe(true)

    // Status returns to active before the turn drains: no end, stream stays.
    wire.observe({ ...base, status: 'active', turnActive: true })
    expect(wire.isActive()).toBe(true)
    expect(
      events.filter((event) => event.type === 'session_ended'),
    ).toHaveLength(0)

    // Turn drains while active: still no end.
    wire.observe({ ...base, status: 'active', turnActive: false })
    expect(wire.isActive()).toBe(true)
    expect(
      events.filter((event) => event.type === 'session_ended'),
    ).toHaveLength(0)
  })

  test('a pending end fires when status becomes undefined and the turn drains', () => {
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
    wire.observe({ ...base, status: undefined, turnActive: false })
    wire.observe({ ...base, status: 'active', turnActive: true })
    wire.observe({ ...base, status: 'ended', turnActive: true })
    expect(wire.isActive()).toBe(true)

    // Session store cleared to undefined while the turn is still active: no end.
    wire.observe({ ...base, status: undefined, turnActive: true })
    expect(wire.isActive()).toBe(true)
    expect(
      events.filter((event) => event.type === 'session_ended'),
    ).toHaveLength(0)

    // Turn drains with status still undefined: deferred end fires once.
    wire.observe({ ...base, status: undefined, turnActive: false })
    expect(wire.isActive()).toBe(false)
    const endEvents = events.filter((event) => event.type === 'session_ended')
    expect(endEvents).toHaveLength(1)
    expect(endEvents[0]).toMatchObject({
      type: 'session_ended',
      reason: 'status_ended',
      status: 'ended',
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a chat switch during a pending end ends the stream once', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = { status: 'ended', chatSurfaceActive: true, cwd: '/repo' }
    wire.observe({ ...base, sessionId: 's-1', turnActive: false })
    wire.observe({
      ...base,
      sessionId: 's-1',
      status: 'active',
      turnActive: true,
    })
    wire.observe({
      ...base,
      sessionId: 's-1',
      status: 'ended',
      turnActive: true,
    })
    expect(wire.isActive()).toBe(true)

    // Switching chats ends the previous stream immediately.
    wire.observe({
      ...base,
      sessionId: 's-2',
      status: 'ended',
      turnActive: true,
    })
    const endEvents = events.filter(
      (event) =>
        event.type === 'session_ended' && (event as any).sessionId === 's-1',
    )
    expect(endEvents.length).toBeGreaterThanOrEqual(1)
    // No later duplicate status end for the old session.
    const countAfterSwitch = events.filter(
      (event) =>
        event.type === 'session_ended' && (event as any).sessionId === 's-1',
    ).length
    // Drain on the new session does not re-end the old one.
    wire.observe({
      ...base,
      sessionId: 's-2',
      status: 'ended',
      turnActive: false,
    })
    expect(
      events.filter(
        (event) =>
          event.type === 'session_ended' && (event as any).sessionId === 's-1',
      ).length,
    ).toBe(countAfterSwitch)
  })

  test('unmount with a pending end ends the stream once', () => {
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
    wire.observe({ ...base, status: undefined, turnActive: false })
    wire.observe({ ...base, status: 'active', turnActive: true })
    wire.observe({ ...base, status: 'ended', turnActive: true })
    expect(wire.isActive()).toBe(true)

    wire.end()
    wire.end()
    expect(
      events.filter((event) => event.type === 'session_ended'),
    ).toHaveLength(1)
    expect(wire.isActive()).toBe(false)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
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

  test('startup takeover_prompt emits purchase_in_use after session_ready', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = { sessionId: 's-1', chatSurfaceActive: true, cwd: '/repo' }
    // Startup with takeover_prompt status (e.g., from a 409 purchase_in_use gate
    // on the initial GET, or a server-side takeover_prompt status).
    wire.observe({ ...base, status: 'takeover_prompt' })
    // The stream emits session_started, session_ready, state_changed (idle),
    // purchase_in_use, and state_changed (blocked_purchase_in_use).
    expect(events[0]).toMatchObject({ type: 'session_started' })
    expect(events[1]).toMatchObject({ type: 'session_ready' })
    expect(events[2]).toMatchObject({
      type: 'state_changed',
      state: 'idle',
    })
    expect(events[3]).toMatchObject({ type: 'purchase_in_use' })
    expect(events[4]).toMatchObject({
      type: 'state_changed',
      state: 'blocked_purchase_in_use',
    })
    expect(events.length).toBe(5)
    expect(wire.isActive()).toBe(true)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)

    // Repeated observations of the same status emit nothing more.
    const count = events.length
    wire.observe({ ...base, status: 'takeover_prompt' })
    expect(events.length).toBe(count)
  })

  test('takeover_prompt after active emits purchase_in_use then admission_dismissed on resolution', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = { sessionId: 's-1', chatSurfaceActive: true, cwd: '/repo' }
    wire.observe({ ...base, status: undefined })
    wire.observe({ ...base, status: 'active' })
    // Admission returns takeover_prompt (e.g., 409 purchase_in_use/purchase_capacity).
    wire.observe({ ...base, status: 'takeover_prompt' })
    expect(types(events)).toContain('purchase_in_use')
    expect(
      events.filter(
        (event) =>
          event.type === 'state_changed' &&
          event.state === 'blocked_purchase_in_use',
      ),
    ).toHaveLength(1)
    expect(wire.isActive()).toBe(true)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)

    // Status returns to active (takeover succeeds): the blocker is dismissed.
    wire.observe({ ...base, status: 'active' })
    expect(types(events)).toContain('admission_dismissed')
    expect(events.at(-1)).toMatchObject({
      type: 'state_changed',
      state: 'idle',
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('takeover_prompt resolution to draft/none ends the stream', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = { sessionId: 's-1', chatSurfaceActive: true, cwd: '/repo' }
    wire.observe({ ...base, status: undefined })
    wire.observe({ ...base, status: 'active' })
    wire.observe({ ...base, status: 'takeover_prompt' })
    expect(wire.isActive()).toBe(true)
    expect(types(events)).toContain('purchase_in_use')

    // User dismisses the prompt (Esc back to draft / status none): stream ends.
    wire.observe({ ...base, status: 'none' })
    expect(wire.isActive()).toBe(false)
    const endEvent = events.find((event) => event.type === 'session_ended')
    expect(endEvent).toMatchObject({
      type: 'session_ended',
      reason: 'status_other',
      status: 'takeover_prompt',
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a second takeover_prompt episode emits a fresh purchase_in_use', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = { sessionId: 's-1', chatSurfaceActive: true, cwd: '/repo' }
    wire.observe({ ...base, status: undefined })
    wire.observe({ ...base, status: 'active' })
    // First prompt episode.
    wire.observe({ ...base, status: 'takeover_prompt' })
    const firstPurchaseInUse = events.find(
      (event) => event.type === 'purchase_in_use',
    )
    expect(firstPurchaseInUse).toBeDefined()
    expect(
      events.filter(
        (event) =>
          event.type === 'state_changed' &&
          event.state === 'blocked_purchase_in_use',
      ),
    ).toHaveLength(1)

    // Resolution to active clears the blocker.
    wire.observe({ ...base, status: 'active' })
    expect(
      events.filter((event) => event.type === 'admission_dismissed'),
    ).toHaveLength(1)

    // A later prompt episode emits a fresh purchase_in_use.
    wire.observe({ ...base, status: 'takeover_prompt' })
    const secondPurchaseInUse = events.filter(
      (event) => event.type === 'purchase_in_use',
    )
    expect(secondPurchaseInUse).toHaveLength(2)
    expect(
      events.filter(
        (event) =>
          event.type === 'state_changed' &&
          event.state === 'blocked_purchase_in_use',
      ),
    ).toHaveLength(2)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('snapshot reports blocked_purchase_in_use while the prompt is visible', () => {
    const events: LifecycleV2Event[] = []
    const wire = createSessionFactsWire({
      sink: (event) => events.push(event),
      now: clock(),
    })
    const base = { sessionId: 's-1', chatSurfaceActive: true, cwd: '/repo' }
    wire.observe({ ...base, status: 'takeover_prompt' })
    // The authority snapshot reports blocked_purchase_in_use while the prompt
    // is visible.
    const session = currentLifecycleV2Session()
    expect(session).toBeDefined()
    const snapshot = session?.authority.snapshot()
    expect(snapshot).toEqual({
      type: 'lifecycle_snapshot',
      schema_version: 2,
      seq: 5,
      sessionId: 's-1',
      state: 'blocked_purchase_in_use',
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(true)

    // Status returns to active (takeover succeeds): snapshot clears to idle.
    wire.observe({ ...base, status: 'active' })
    const sessionAfter = currentLifecycleV2Session()
    expect(sessionAfter).toBeDefined()
    const snapshotAfter = sessionAfter?.authority.snapshot()
    expect(snapshotAfter).toEqual({
      type: 'lifecycle_snapshot',
      schema_version: 2,
      seq: 7,
      sessionId: 's-1',
      state: 'idle',
    })
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('existing active-session behavior is unchanged by purchase_in_use', () => {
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

    wire.observe({ ...base, status: 'active' })
    expect(publishPromptAccepted('turn-1')).toBe(true)
    expect(
      events.some(
        (event) =>
          event.type === 'prompt_accepted' && event.turnId === 'turn-1',
      ),
    ).toBe(true)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)

    // Normal session end still works.
    wire.observe({ ...base, status: 'ended' })
    expect(events.at(-1)?.type).toBe('session_ended')
    expect(wire.isActive()).toBe(false)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })
})
