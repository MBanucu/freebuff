import { useEffect, useRef } from 'react'

import { useChatStore } from '../state/chat-store'
import { useFreebuffSessionStore } from '../state/freebuff-session-store'
import { emit } from './emitter'
import type { LifecycleState } from './events'

export interface LifecycleWireOpts {
  cwd: () => string
  chatSurfaceActive: () => boolean
}

/**
 * Minimal, consumer-neutral lifecycle wiring derived only from observable
 * store state (chat store + free-session store). It does not touch the
 * message queue internals and adds no pre-renderer signal handlers.
 *
 * Parity gaps (honest, not emitted here): prompt_accepted, turn_started,
 * turn_blocked, turn_resumed, and turn_completed. Their turn ids live in
 * the send/queue layer, which this wiring must not touch, and no truthful
 * turn id can be derived from store state alone.
 */
export function useLifecycleWire(opts: LifecycleWireOpts): void {
  const optsRef = useRef(opts)
  optsRef.current = opts

  const startedSessionId = useRef<string | undefined>(undefined)
  const endedSessionId = useRef<string | undefined>(undefined)
  const prevSessionStatus = useRef<string | undefined>(undefined)
  const readyEmittedFor = useRef<string | undefined>(undefined)
  const prevCoarseState = useRef<LifecycleState | undefined>(undefined)

  const coarseState = (
    status: string | undefined,
    sessionId: string | undefined,
  ): LifecycleState | undefined => {
    if (!sessionId) return undefined
    if (status === 'takeover_prompt' || status?.includes('blocked')) {
      return 'blocked'
    }
    if (status === 'active') return 'working'
    return 'idle'
  }

  const observe = () => {
    const sessionId = useChatStore.getState().chatSessionId
    const status = useFreebuffSessionStore.getState().session?.status

    if (sessionId && startedSessionId.current !== sessionId) {
      startedSessionId.current = sessionId
      readyEmittedFor.current = undefined
      emit({
        type: 'session_started',
        sessionId,
        cwd: optsRef.current.cwd(),
      })
    }

    if (
      prevSessionStatus.current === 'active' &&
      status !== undefined &&
      status !== 'active' &&
      startedSessionId.current &&
      endedSessionId.current !== startedSessionId.current
    ) {
      endedSessionId.current = startedSessionId.current
      emit({
        type: 'session_ended',
        sessionId: startedSessionId.current,
        reason: `status: ${status}`,
      })
    }
    prevSessionStatus.current = status

    if (
      sessionId &&
      optsRef.current.chatSurfaceActive() &&
      readyEmittedFor.current !== sessionId
    ) {
      readyEmittedFor.current = sessionId
      emit({ type: 'session_ready', sessionId })
    }

    const next = coarseState(status, sessionId)
    if (next !== undefined && prevCoarseState.current !== next) {
      prevCoarseState.current = next
      emit({ type: 'state_changed', state: next })
    }
  }

  // Observe store changes; session_ready is render-derived, so also
  // re-observe on every render pulse via the effect below.
  useEffect(() => {
    observe()
    const unsubChat = useChatStore.subscribe(observe)
    const unsubSession = useFreebuffSessionStore.subscribe(observe)
    return () => {
      unsubChat()
      unsubSession()
      // A clean quit unmounts the app without a session-status transition,
      // so emit the final session_ended here if it has not fired yet. The
      // emitter flushes it best-effort before closing the socket; if the
      // process dies before unmount, consumers release on disconnect.
      if (
        startedSessionId.current &&
        endedSessionId.current !== startedSessionId.current
      ) {
        endedSessionId.current = startedSessionId.current
        emit({
          type: 'session_ended',
          sessionId: startedSessionId.current,
          reason: 'unmount',
        })
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    observe()
  })
}
