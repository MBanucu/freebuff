import { beforeEach, describe, expect, test } from 'bun:test'

import {
  admissionBlockerForGate,
  admissionBlockerForStatus,
  admissionFailureStatus,
  publishAdmissionBlocker,
  publishAdmissionDismissed,
  syncAdmissionBlocker,
} from './admission-blockers'
import {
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

function startReadySession(): LifecycleV2Event[] {
  const events: LifecycleV2Event[] = []
  startLifecycleV2Session('s-1', {
    sink: (event) => events.push(event),
    now: clock(),
  })
  publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
  publishLifecycleV2({ type: 'session_ready' })
  return events
}

function types(events: LifecycleV2Event[]): string[] {
  return events.map((event) => event.type)
}

beforeEach(() => {
  resetLifecycleV2SessionForTests()
})

describe('admission blocker mappings', () => {
  test('admission UI statuses map to one distinct blocker each', () => {
    expect(admissionBlockerForStatus('rate_limited')).toEqual({
      type: 'hours_paywall',
      reason: 'rate_limited',
    })
    expect(admissionBlockerForStatus('paywall')).toEqual({
      type: 'hours_paywall',
      reason: 'paywall',
    })
    expect(admissionBlockerForStatus('superseded')).toEqual({
      type: 'session_taken_over',
    })
    expect(admissionBlockerForStatus('session_expired')).toEqual({
      type: 'session_expired',
    })
    expect(admissionBlockerForStatus('request_timeout')).toEqual({
      type: 'admission_timeout',
    })
    expect(admissionBlockerForStatus('server_error')).toEqual({
      type: 'admission_server_error',
    })
    expect(admissionBlockerForStatus('request_refused')).toEqual({
      type: 'admission_refused',
    })
    expect(admissionBlockerForStatus('request_failed')).toEqual({
      type: 'admission_failed',
    })
    // An uncatalogued status keeps its raw code in the fallback blocker.
    expect(admissionBlockerForStatus('banned')).toEqual({
      type: 'admission_error',
      code: 'banned',
    })
    expect(admissionBlockerForStatus('start_error')).toEqual({
      type: 'admission_error',
      code: 'start_error',
    })
    expect(admissionBlockerForStatus(undefined)).toBeNull()
  })

  test('purchase_claim_released failure maps to the released_session blocker', () => {
    const status = admissionFailureStatus({ type: 'purchase_claim_released' })
    expect(status).toBe('purchase_claim_released')
    expect(admissionBlockerForStatus(status)).toEqual({
      type: 'released_session',
    })
    // Ordinary failure types keep their existing statuses.
    expect(admissionFailureStatus({ type: 'timeout' })).toBe('request_timeout')
    expect(admissionFailureStatus({ type: 'http', statusCode: 503 })).toBe(
      'server_error',
    )
    expect(admissionFailureStatus({ type: 'other' })).toBe('request_failed')
  })

  test('dismissing a blocker returns to idle and allows a later blocker', () => {
    const events = startReadySession()
    expect(
      publishAdmissionBlocker(admissionBlockerForStatus('rate_limited')),
    ).toBe(true)
    expect(
      events.some(
        (event) =>
          event.type === 'state_changed' &&
          event.state === 'blocked_hours_paywall',
      ),
    ).toBe(true)

    expect(publishAdmissionDismissed()).toBe(true)
    expect(publishAdmissionDismissed()).toBe(false)
    expect(
      events.some(
        (event) => event.type === 'state_changed' && event.state === 'idle',
      ),
    ).toBe(true)

    // A different blocker is accepted after the previous modal is dismissed.
    expect(publishAdmissionBlocker({ type: 'session_expired' })).toBe(true)
    expect(types(events)).toContain('admission_dismissed')
    expect(types(events)).toContain('session_expired')
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('validator rejects admission_dismissed without an active blocker', () => {
    const events = startReadySession()
    const invalid = [
      ...events,
      {
        schema_version: 2,
        seq: events.at(-1)!.seq + 1,
        ts: baseTs + 9999,
        sessionId: 's-1',
        type: 'admission_dismissed',
      },
    ]
    const validation = validateLifecycleV2Stream(invalid)
    expect(validation.ok).toBe(false)
    expect(
      validation.errors.some((error) => error.includes('admission_dismissed')),
    ).toBe(true)
  })

  test('identical blocker payloads do not dismiss or republish', () => {
    const events = startReadySession()
    let current = syncAdmissionBlocker(null, 'rate_limited')
    expect(current).toEqual({ type: 'hours_paywall', reason: 'rate_limited' })
    const before = events.length
    // Same status again: identical payload, no new event.
    current = syncAdmissionBlocker(current, 'rate_limited')
    expect(current).toEqual({ type: 'hours_paywall', reason: 'rate_limited' })
    expect(events.length).toBe(before)

    // Dismiss returns to idle; two statuses with the same payload suppress.
    current = syncAdmissionBlocker(current, undefined)
    expect(current).toBeNull()
    expect(types(events)).toContain('admission_dismissed')
    current = syncAdmissionBlocker(current, 'session_expired')
    expect(current).toEqual({ type: 'session_expired' })
    const afterExpired = events.length
    // `expired` maps to the same session_expired blocker payload.
    current = syncAdmissionBlocker(current, 'expired')
    expect(current).toEqual({ type: 'session_expired' })
    expect(events.length).toBe(afterExpired)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('same-type payload changes dismiss and republish the new detail', () => {
    const events = startReadySession()
    let current = syncAdmissionBlocker(null, 'rate_limited')
    expect(current).toEqual({ type: 'hours_paywall', reason: 'rate_limited' })
    // rate_limited -> paywall: dismiss then publish the paywall reason.
    current = syncAdmissionBlocker(current, 'paywall')
    expect(current).toEqual({ type: 'hours_paywall', reason: 'paywall' })
    const paywallEvents = events.filter(
      (event) => event.type === 'hours_paywall',
    )
    expect(
      paywallEvents.map((event) => (event as { reason?: string }).reason),
    ).toEqual(['rate_limited', 'paywall'])
    expect(
      types(events).filter((type) => type === 'admission_dismissed'),
    ).toEqual(['admission_dismissed'])
    const dismissIndex = events.findIndex(
      (event) => event.type === 'admission_dismissed',
    )
    const paywallIndex = events.findIndex(
      (event) =>
        event.type === 'hours_paywall' &&
        (event as { reason?: string }).reason === 'paywall',
    )
    expect(dismissIndex).toBeGreaterThan(-1)
    expect(paywallIndex).toBeGreaterThan(dismissIndex)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)

    // Same for the admission_error fallback: a new raw code replaces the old.
    current = syncAdmissionBlocker(current, undefined)
    current = syncAdmissionBlocker(current, 'session_limit_reached')
    expect(current).toEqual({
      type: 'admission_error',
      code: 'session_limit_reached',
    })
    current = syncAdmissionBlocker(current, 'other_uncatalogued_gate')
    expect(current).toEqual({
      type: 'admission_error',
      code: 'other_uncatalogued_gate',
    })
    const codes = events
      .filter((event) => event.type === 'admission_error')
      .map((event) => (event as { code?: string }).code)
    expect(codes).toEqual(['session_limit_reached', 'other_uncatalogued_gate'])
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('a source that published nothing does not dismiss another active blocker', () => {
    const events = startReadySession()
    // Another source (for example the gate handler) already blocks the stream.
    expect(
      publishAdmissionBlocker(
        admissionBlockerForGate('session_superseded', 'taken_over'),
      ),
    ).toBe(true)
    // This source's publish is ignored by the authority, so it tracks nothing.
    let current = syncAdmissionBlocker(null, 'rate_limited')
    expect(current).toBeNull()
    // Clearing its failed status must not dismiss the other source's blocker.
    current = syncAdmissionBlocker(current, undefined)
    expect(current).toBeNull()
    expect(
      types(events).filter((type) => type === 'admission_dismissed'),
    ).toEqual([])
    expect(types(events)).toContain('session_taken_over')
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('gate kinds map session_superseded by reason and skip request-only errors', () => {
    expect(admissionBlockerForGate('session_expired')).toEqual({
      type: 'session_expired',
    })
    expect(admissionBlockerForGate('waiting_room_required')).toEqual({
      type: 'waiting_room_required',
    })
    expect(admissionBlockerForGate('session_model_mismatch')).toEqual({
      type: 'session_model_mismatch',
    })
    expect(admissionBlockerForGate('session_superseded', 'taken_over')).toEqual(
      {
        type: 'session_taken_over',
      },
    )
    // A session_superseded gate without a reason keeps the takeover reading.
    expect(admissionBlockerForGate('session_superseded')).toEqual({
      type: 'session_taken_over',
    })
    expect(
      admissionBlockerForGate('session_superseded', 'refunded_start'),
    ).toEqual({
      type: 'session_superseded',
      reason: 'refunded_start',
    })
    expect(
      admissionBlockerForGate('session_superseded', 'session_closed'),
    ).toEqual({
      type: 'session_superseded',
      reason: 'session_closed',
    })
    expect(admissionBlockerForGate('waiting_room_queued')).toEqual({
      type: 'waiting_room_queued',
    })
    expect(admissionBlockerForGate('model_unavailable')).toBeNull()
    // An uncatalogued gate code keeps its raw code in the fallback blocker.
    expect(admissionBlockerForGate('session_limit_reached')).toEqual({
      type: 'admission_error',
      code: 'session_limit_reached',
    })
  })

  test('publishing a blocker blocks the projection and a second is ignored', () => {
    const events = startReadySession()
    expect(
      publishAdmissionBlocker(admissionBlockerForStatus('rate_limited')),
    ).toBe(true)
    // Second source for the same active modal/failure is ignored by authority.
    expect(
      publishAdmissionBlocker(admissionBlockerForGate('session_expired')),
    ).toBe(false)
    expect(types(events).filter((type) => type === 'hours_paywall')).toEqual([
      'hours_paywall',
    ])
    expect(types(events).filter((type) => type === 'session_expired')).toEqual(
      [],
    )
    expect(
      events.some(
        (event) =>
          event.type === 'state_changed' &&
          event.state === 'blocked_hours_paywall',
      ),
    ).toBe(true)
    // The next turn clears the blocker.
    expect(
      publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-1' }),
    ).toBe(true)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test('released-session blocker emits on the stream and validates', () => {
    const events = startReadySession()
    expect(
      publishAdmissionBlocker(
        admissionBlockerForStatus('purchase_claim_released'),
      ),
    ).toBe(true)
    expect(types(events)).toContain('released_session')
    expect(
      events.some(
        (event) =>
          event.type === 'state_changed' &&
          event.state === 'blocked_released_session',
      ),
    ).toBe(true)
    expect(validateLifecycleV2Stream(events).ok).toBe(true)
  })

  test.each([
    [
      'taken_over gate',
      admissionBlockerForGate('session_superseded', 'taken_over'),
    ],
    [
      'taken_over gate without reason',
      admissionBlockerForGate('session_superseded'),
    ],
    ['superseded status', admissionBlockerForStatus('superseded')],
  ])(
    'session_taken_over blocker emits and validates (%s)',
    (_label, blocker) => {
      const events = startReadySession()
      expect(publishAdmissionBlocker(blocker)).toBe(true)
      expect(types(events)).toContain('session_taken_over')
      expect(types(events)).not.toContain('released_session')
      expect(
        events.some(
          (event) =>
            event.type === 'state_changed' &&
            event.state === 'blocked_session_taken_over',
        ),
      ).toBe(true)
      expect(validateLifecycleV2Stream(events).ok).toBe(true)
    },
  )
})
