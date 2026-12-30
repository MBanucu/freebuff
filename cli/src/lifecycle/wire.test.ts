import { describe, expect, test } from 'bun:test'

import {
  buildSessionStartedEvent,
  deriveLifecycleState,
  shouldFireDeferredV1StatusEnd,
  type LifecycleStateInput,
} from './wire'

const base: LifecycleStateInput = {
  sessionId: 'session-1',
  sessionStatus: 'active',
  askUser: false,
  chainInProgress: false,
  streamingCount: 0,
  activeSubagentCount: 0,
  retrying: false,
  capacityWait: false,
  runningBashCount: 0,
  sessionReady: true,
}

describe('deriveLifecycleState', () => {
  test('active session with no turn activity is idle', () => {
    // Regression: 'active' is the whole free session, not a running turn,
    // so it must not pin the state to working after a prompt completes.
    expect(deriveLifecycleState(base)).toBe('idle')
  })

  test('streaming is working, and streaming ending returns to idle', () => {
    expect(deriveLifecycleState({ ...base, streamingCount: 1 })).toBe('working')
    expect(deriveLifecycleState({ ...base, streamingCount: 0 })).toBe('idle')
  })

  test('every turn-activity signal derives working', () => {
    expect(deriveLifecycleState({ ...base, chainInProgress: true })).toBe(
      'working',
    )
    expect(deriveLifecycleState({ ...base, activeSubagentCount: 2 })).toBe(
      'working',
    )
    expect(deriveLifecycleState({ ...base, retrying: true })).toBe('working')
    expect(deriveLifecycleState({ ...base, capacityWait: true })).toBe(
      'working',
    )
    expect(deriveLifecycleState({ ...base, runningBashCount: 1 })).toBe(
      'working',
    )
  })

  test('blocked wins over working', () => {
    expect(
      deriveLifecycleState({ ...base, askUser: true, streamingCount: 1 }),
    ).toBe('blocked')
    expect(
      deriveLifecycleState({
        ...base,
        sessionStatus: 'takeover_prompt',
        chainInProgress: true,
      }),
    ).toBe('blocked')
    expect(
      deriveLifecycleState({ ...base, sessionStatus: 'blocked_capacity' }),
    ).toBe('blocked')
  })

  test('before session_ready, startup idle is suppressed', () => {
    // Nothing until session_ready, then idle: no idle (and no
    // working) report precedes readiness at startup.
    expect(
      deriveLifecycleState({ ...base, sessionReady: false }),
    ).toBeUndefined()
    expect(deriveLifecycleState({ ...base, sessionReady: true })).toBe('idle')
  })

  test('before session_ready, blocked derives but working is silence', () => {
    expect(
      deriveLifecycleState({ ...base, sessionReady: false, askUser: true }),
    ).toBe('blocked')
    expect(
      deriveLifecycleState({
        ...base,
        sessionReady: false,
        sessionStatus: 'takeover_prompt',
      }),
    ).toBe('blocked')
    // Admission/chain activity resolving during startup is not a
    // turn yet: no working before session_ready. The same signal
    // after readiness derives working (base has sessionReady: true).
    expect(
      deriveLifecycleState({ ...base, sessionReady: false, streamingCount: 1 }),
    ).toBeUndefined()
    expect(
      deriveLifecycleState({
        ...base,
        sessionReady: false,
        chainInProgress: true,
      }),
    ).toBeUndefined()
    expect(deriveLifecycleState({ ...base, streamingCount: 1 })).toBe('working')
  })

  test('no session id reports nothing', () => {
    expect(
      deriveLifecycleState({
        ...base,
        sessionId: undefined,
        streamingCount: 1,
      }),
    ).toBeUndefined()
  })

  test('an active turn stays working when session status ends mid-turn', () => {
    // Status becoming non-active must not override turn activity: a
    // still-running turn keeps deriving working instead of idle.
    expect(
      deriveLifecycleState({
        ...base,
        sessionStatus: 'ended',
        streamingCount: 1,
      }),
    ).toBe('working')
    expect(
      deriveLifecycleState({
        ...base,
        sessionStatus: 'ended',
        chainInProgress: true,
      }),
    ).toBe('working')
    expect(
      deriveLifecycleState({
        ...base,
        sessionStatus: 'ended',
        runningBashCount: 1,
      }),
    ).toBe('working')
    // Once activity drains, a non-active status returns to idle.
    expect(
      deriveLifecycleState({ ...base, sessionStatus: 'ended' }),
    ).toBe('idle')
  })
})

describe('buildSessionStartedEvent', () => {
  test('carries the conversation id, cwd, and selected model', () => {
    expect(
      buildSessionStartedEvent(
        '2026-12-24T19-17-26.360Z',
        '/work/freebuff-17',
        'm-9a7e098cc1',
      ),
    ).toEqual({
      type: 'session_started',
      sessionId: '2026-12-24T19-17-26.360Z',
      cwd: '/work/freebuff-17',
      model: 'm-9a7e098cc1',
    })
  })

  test('omits model when unknown so the legacy shape stays unchanged', () => {
    expect(buildSessionStartedEvent('s-1', '/repo')).toEqual({
      type: 'session_started',
      sessionId: 's-1',
      cwd: '/repo',
    })
    expect(buildSessionStartedEvent('s-1', '/repo', '')).toEqual({
      type: 'session_started',
      sessionId: 's-1',
      cwd: '/repo',
    })
  })
})

describe('shouldFireDeferredV1StatusEnd', () => {
  test('fires when the turn has drained and status is non-active', () => {
    expect(shouldFireDeferredV1StatusEnd('ended', false)).toBe(true)
  })

  test('does not fire while the turn is still active', () => {
    expect(shouldFireDeferredV1StatusEnd('ended', true)).toBe(false)
  })

  test('does not fire when status returns to active', () => {
    expect(shouldFireDeferredV1StatusEnd('active', false)).toBe(false)
  })

  test('fires when the session status is cleared to undefined and the turn drains', () => {
    // Regression for the BYOK/switch case: a cleared store must still let
    // the deferred v1 status end fire once the turn drains.
    expect(shouldFireDeferredV1StatusEnd(undefined, false)).toBe(true)
  })
})
