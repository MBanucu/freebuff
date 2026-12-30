import { useEffect, useRef } from 'react'

import { peekCurrentChatId, subscribeCurrentChatId } from '../project-files'
import { useChatStore } from '../state/chat-store'
import { useFreebuffChatStore } from '../state/freebuff-chat-store'
import {
  getSelectedFreebuffModel,
  useFreebuffModelStore,
} from '../state/freebuff-model-store'
import { useFreebuffSessionStore } from '../state/freebuff-session-store'
import { emit } from './emitter'
import type { LifecycleState, SessionStartedEvent } from './events'
import { createSessionFactsWire, type SessionFactsWire } from './session-facts'
import { lifecycleSocketPath, lifecycleTransportMode } from './transport-mode'
import { createLifecycleV2SocketTransport } from './v2-socket-transport'

export interface LifecycleWireOpts {
  cwd: () => string
  chatSurfaceActive: () => boolean
  /**
   * Conversation id for this launch, when the caller knows it before the
   * chat store loads one (`--continue <id>` or a freshly minted chat). Null
   * for a bare `--continue`, where the id arrives when the chat loads.
   */
  initialSessionId?: string | null
}

export interface LifecycleStateInput {
  /** Chat session id; without one there is nothing to report yet. */
  sessionId: string | undefined
  /**
   * Free-session status. 'active' means the whole free session is active,
   * not that a turn is running, so it must never derive 'working' on its
   * own; it only contributes blocked and session lifecycle signals.
   */
  sessionStatus: string | undefined
  /** Ask-user dialog open: the agent cannot proceed without the user. */
  askUser: boolean
  /** A turn chain is in flight. */
  chainInProgress: boolean
  /** Agents currently streaming. */
  streamingCount: number
  /** Subagents currently active. */
  activeSubagentCount: number
  /** A stream retry wait keeps the turn alive between streams. */
  retrying: boolean
  /** A capacity deferral wait keeps the turn alive between streams. */
  capacityWait: boolean
  /** Bash commands still running on the agent's behalf. */
  runningBashCount: number
  /**
   * session_ready already emitted for this session. Before that,
   * startup derives neither idle nor working: admission/chain
   * activity resolving during startup is not a turn yet, and the
   * first state report is the idle after session_ready. Blocked
   * still derives, since a genuine blocked surface must not be
   * silenced.
   */
  sessionReady: boolean
}

/**
 * Coarse lifecycle state from observable store state. Priority:
 * blocked > working > idle. Working derives only from turn activity, so
 * an active session awaiting input reads idle, and a finished turn
 * returns to idle as soon as its activity signals clear. Before
 * session_ready, idle and working are suppressed (undefined):
 * startup reports nothing until session_ready, then idle.
 */
export function deriveLifecycleState(
  input: LifecycleStateInput,
): LifecycleState | undefined {
  if (!input.sessionId) return undefined
  if (
    input.askUser ||
    input.sessionStatus === 'takeover_prompt' ||
    input.sessionStatus?.includes('blocked')
  ) {
    return 'blocked'
  }
  if (!input.sessionReady) return undefined
  if (
    input.chainInProgress ||
    input.streamingCount > 0 ||
    input.activeSubagentCount > 0 ||
    input.retrying ||
    input.capacityWait ||
    input.runningBashCount > 0
  ) {
    return 'working'
  }
  return 'idle'
}

/**
 * Whether a deferred v1 status end may fire now. A pending end is held
 * while a turn is still active; it also fires when the session status has
 * been cleared (undefined), not only when it is a non-active value.
 */
export function shouldFireDeferredV1StatusEnd(
  status: string | undefined,
  turnActive: boolean,
): boolean {
  return status !== 'active' && !turnActive
}

/**
 * Draft `session_started` payload. `model` is included only when known, so
 * older consumers see the exact original shape. The session id is the
 * conversation id (the `--continue` id), not a per-launch runtime UUID.
 */
export function buildSessionStartedEvent(
  sessionId: string,
  cwd: string,
  model?: string | null,
): Omit<SessionStartedEvent, 'seq' | 'ts'> {
  return {
    type: 'session_started',
    sessionId,
    cwd,
    ...(model ? { model } : {}),
  }
}

/**
 * Minimal, consumer-neutral lifecycle wiring derived only from observable
 * store state (chat store + free-session store) plus the v2 session facts
 * published here. It does not touch the message queue internals and adds no
 * pre-renderer signal handlers.
 *
 * The v2 session authority is started per chat session and receives
 * session_started, session_ready and session_ended; prompt and turn facts
 * come from the queue/send/ask-user emit points. v1 events stay additive for
 * the deployed consumer.
 */
export function useLifecycleWire(opts: LifecycleWireOpts): void {
  const optsRef = useRef(opts)
  optsRef.current = opts

  const sessionIdRef = useRef<string | null>(
    opts.initialSessionId ?? peekCurrentChatId() ?? null,
  )
  const startedSessionId = useRef<string | undefined>(undefined)
  const startedModel = useRef<string | undefined>(undefined)
  const endedSessionId = useRef<string | undefined>(undefined)
  const prevSessionStatus = useRef<string | undefined>(undefined)
  const pendingV1StatusEnd = useRef<string | undefined>(undefined)
  const readyEmittedFor = useRef<string | undefined>(undefined)
  const prevCoarseState = useRef<LifecycleState | undefined>(undefined)
  const sessionFactsRef = useRef<SessionFactsWire | null>(null)
  if (!sessionFactsRef.current) {
    const socketPath = lifecycleSocketPath()
    const v2Transport =
      lifecycleTransportMode() === 'v2' && socketPath
        ? createLifecycleV2SocketTransport({ socketPath })
        : undefined
    sessionFactsRef.current = createSessionFactsWire({ transport: v2Transport })
  }

  const observe = () => {
    const chat = useChatStore.getState()
    const sessionId = sessionIdRef.current ?? undefined
    const model = getSelectedFreebuffModel()
    const status = useFreebuffSessionStore.getState().session?.status
    const admission = useFreebuffChatStore.getState().admission
    const releasedSession =
      admission?.phase === 'failed' &&
      admission.status === 'purchase_claim_released'

    const turnActive =
      chat.isChainInProgress ||
      chat.streamingAgents.size > 0 ||
      chat.activeSubagents.size > 0 ||
      chat.isRetrying ||
      chat.isCapacityWait ||
      chat.pendingBashMessages.filter((message) => message.isRunning)
        .length > 0

    sessionFactsRef.current!.observe({
      sessionId,
      status,
      chatSurfaceActive: optsRef.current.chatSurfaceActive(),
      cwd: optsRef.current.cwd(),
      model,
      releasedSession,
      turnActive,
    })

    if (sessionId && startedSessionId.current !== sessionId) {
      startedSessionId.current = sessionId
      startedModel.current = model
      readyEmittedFor.current = undefined
      prevCoarseState.current = undefined
      pendingV1StatusEnd.current = undefined
      emit(buildSessionStartedEvent(sessionId, optsRef.current.cwd(), model))
    } else if (
      sessionId &&
      startedSessionId.current === sessionId &&
      startedModel.current !== model
    ) {
      // The selected model changes without switching conversations; re-report
      // the same session so consumers refresh their launch metadata.
      startedModel.current = model
      emit(buildSessionStartedEvent(sessionId, optsRef.current.cwd(), model))
    }

    if (
      prevSessionStatus.current === 'active' &&
      status !== undefined &&
      status !== 'active' &&
      startedSessionId.current &&
      endedSessionId.current !== startedSessionId.current
    ) {
      if (turnActive) {
        pendingV1StatusEnd.current = status
      } else {
        endedSessionId.current = startedSessionId.current
        emit({
          type: 'session_ended',
          sessionId: startedSessionId.current,
          reason: `status: ${status}`,
        })
      }
    }
    prevSessionStatus.current = status

    // Deferred v1 status end: emit once when the turn drains.
    if (
      pendingV1StatusEnd.current !== undefined &&
      startedSessionId.current &&
      endedSessionId.current !== startedSessionId.current
    ) {
      if (status === 'active') {
        pendingV1StatusEnd.current = undefined
      } else if (shouldFireDeferredV1StatusEnd(status, turnActive)) {
        const deferredStatus = pendingV1StatusEnd.current
        pendingV1StatusEnd.current = undefined
        endedSessionId.current = startedSessionId.current
        emit({
          type: 'session_ended',
          sessionId: startedSessionId.current,
          reason: `status: ${deferredStatus}`,
        })
      }
    }

    if (
      sessionId &&
      optsRef.current.chatSurfaceActive() &&
      readyEmittedFor.current !== sessionId
    ) {
      readyEmittedFor.current = sessionId
      emit({ type: 'session_ready', sessionId })
    }

    const next = deriveLifecycleState({
      sessionId,
      sessionStatus: status,
      askUser: chat.askUserState !== null,
      chainInProgress: chat.isChainInProgress,
      streamingCount: chat.streamingAgents.size,
      activeSubagentCount: chat.activeSubagents.size,
      retrying: chat.isRetrying,
      capacityWait: chat.isCapacityWait,
      runningBashCount: chat.pendingBashMessages.filter(
        (message) => message.isRunning,
      ).length,
      sessionReady: readyEmittedFor.current === sessionId,
    })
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
    const unsubModel = useFreebuffModelStore.subscribe(observe)
    // The released-session modal lives in the chat admission store; observe
    // its failure synchronously so the stream opens before the admission
    // hook publishes the released_session blocker.
    const unsubFreebuffChat = useFreebuffChatStore.subscribe(observe)
    const unsubChatId = subscribeCurrentChatId((chatId) => {
      sessionIdRef.current = chatId
      observe()
    })
    return () => {
      unsubChat()
      unsubSession()
      unsubModel()
      unsubFreebuffChat()
      unsubChatId()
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
      pendingV1StatusEnd.current = undefined
      sessionFactsRef.current!.end()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    observe()
  })
}
