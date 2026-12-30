/**
 * Pure session-fact state machine for lifecycle v2.
 *
 * Kept free of React/opentui imports so the session lifecycle can be tested
 * directly. One v2 stream runs per chat session. When the Freebuff session
 * goes from active to non-active the stream ends; if the user rejoins in the
 * same chat, a fresh stream starts with session_started and then
 * session_ready. A chat switch starts a new stream (which ends the previous
 * one automatically), and unmount ends the active stream.
 */

import {
  endLifecycleV2Session,
  publishLifecycleV2,
  startLifecycleV2Session,
} from './v2-session'
import type { LifecycleV2Listener } from './v2-authority'
import { sessionEndReasonForStatus } from './v2'

export interface SessionFactsInput {
  sessionId: string | undefined
  status: string | undefined
  chatSurfaceActive: boolean
  cwd: string
  model?: string | null
  /** The released-session modal is shown for an already-ended session. */
  releasedSession?: boolean
  /** True when a turn is still in flight. */
  turnActive?: boolean
}

export interface SessionFactsTransport {
  connect(sessionId: string): void
  close(): void
}

export interface SessionFactsWireOptions {
  sink?: LifecycleV2Listener
  now?: () => number
  /** Optional out-of-process transport (v2 socket transport when configured). */
  transport?: SessionFactsTransport
}

export interface SessionFactsWire {
  observe(input: SessionFactsInput): void
  end(): void
  isActive(): boolean
}

export function createSessionFactsWire(
  options: SessionFactsWireOptions = {},
): SessionFactsWire {
  let activeSessionId: string | undefined
  let endedSessionId: string | undefined
  let ready = false
  let prevStatus: string | undefined
  // True while the active stream belongs to the post-end released modal.
  let releasedStream = false
  // True while the active stream belongs to a post-end superseded notice.
  let takenOverStream = false
  // True when this stream published session_taken_over from the status.
  let supersededNoticed = false
  // True when this stream published purchase_in_use from the status.
  let purchaseInUseNoticed = false
  // Deferred status-derived end waiting for the active turn to drain.
  let pendingStatusEnd: string | undefined

  const startStream = (sessionId: string, input: SessionFactsInput) => {
    startLifecycleV2Session(sessionId, { sink: options.sink, now: options.now })
    activeSessionId = sessionId
    endedSessionId = undefined
    ready = false
    releasedStream = false
    takenOverStream = false
    supersededNoticed = false
    purchaseInUseNoticed = false
    pendingStatusEnd = undefined
    // The takeover prompt is not a terminal status; do not set a deferred end
    // when the status changes to takeover_prompt from active.
    publishLifecycleV2({
      type: 'session_started',
      cwd: input.cwd,
      ...(input.model ? { model: input.model } : {}),
    })
    options.transport?.connect(sessionId)
  }

  return {
    observe(input) {
      const { sessionId, status } = input
      const turnActive = input.turnActive === true
      const previousStatus = prevStatus
      prevStatus = status

      // A post-end superseded notice stream ends when the status changes or
      // the chat switches; a fresh stream starts below for the new state.
      if (
        takenOverStream &&
        activeSessionId !== undefined &&
        (status !== 'superseded' ||
          (sessionId !== undefined && activeSessionId !== sessionId))
      ) {
        const ended = activeSessionId
        endLifecycleV2Session('status_other', 'superseded')
        options.transport?.close()
        activeSessionId = undefined
        endedSessionId = ended
        ready = false
        takenOverStream = false
        supersededNoticed = false
        pendingStatusEnd = undefined
      }

      // A different chat session starts a new stream; the session authority
      // ends the previous stream first when one is still active.
      if (sessionId && activeSessionId !== sessionId) {
        // After a status end in this chat, wait for status active to rejoin
        // instead of restarting immediately on the next non-active pulse.
        const waitsForRejoin =
          endedSessionId === sessionId && status !== 'active'
        if (!waitsForRejoin) startStream(sessionId, input)
      }

      // Freebuff session ended in this chat: close the stream. A later active
      // status starts a fresh stream with session_started + session_ready.
      if (
        previousStatus === 'active' &&
        status !== undefined &&
        status !== 'active' &&
        status !== 'takeover_prompt' &&
        activeSessionId !== undefined
      ) {
        // Another CLI rotated our instance id: report the known takeover on
        // the open stream before the stream ends. The authority ignores this
        // when a gate already published the same blocker.
        if (status === 'superseded') {
          publishLifecycleV2({ type: 'session_taken_over' })
        }
        if (turnActive) {
          // Defer the status-derived end until the turn drains.
          pendingStatusEnd = status
        } else {
          const ended = activeSessionId
          const end = sessionEndReasonForStatus(status)
          endLifecycleV2Session(end.reason, end.status)
          options.transport?.close()
          activeSessionId = undefined
          endedSessionId = ended
          ready = false
          releasedStream = false
          takenOverStream = false
          supersededNoticed = false
          purchaseInUseNoticed = false
          pendingStatusEnd = undefined
        }
      }

      // The takeover prompt is on screen. When the status leaves takeover_prompt
      // for a non-active value, end the stream (deferred if a turn is in flight).
      if (
        previousStatus === 'takeover_prompt' &&
        status !== undefined &&
        status !== 'active' &&
        status !== 'takeover_prompt' &&
        activeSessionId !== undefined
      ) {
        if (turnActive) {
          pendingStatusEnd = 'takeover_prompt'
        } else {
          const ended = activeSessionId
          endLifecycleV2Session('status_other', 'takeover_prompt')
          options.transport?.close()
          activeSessionId = undefined
          endedSessionId = ended
          ready = false
          releasedStream = false
          takenOverStream = false
          supersededNoticed = false
          purchaseInUseNoticed = false
          pendingStatusEnd = undefined
        }
      }

      // The poll already ended the stream, then the next admission returned
      // purchase_claim_released. Open a fresh stream for the same session so
      // the released-session modal reaches the wire in the blocked state.
      if (
        input.releasedSession === true &&
        sessionId &&
        activeSessionId === undefined
      ) {
        startStream(sessionId, input)
        releasedStream = true
      }

      // The earlier stream ended, then the session became superseded (for
      // example a takeover gate on an ended session). Open a fresh stream so
      // the superseded notice reaches the wire without a prior active stream.
      if (
        status === 'superseded' &&
        previousStatus !== 'active' &&
        sessionId &&
        activeSessionId === undefined
      ) {
        startStream(sessionId, input)
        takenOverStream = true
      }

      // Deferred status-derived end: fire once the active turn drains.
      if (pendingStatusEnd !== undefined) {
        if (activeSessionId === undefined) {
          pendingStatusEnd = undefined
        } else if (status === 'active') {
          pendingStatusEnd = undefined
        } else if (!turnActive) {
          const originalStatus = pendingStatusEnd
          pendingStatusEnd = undefined
          const ended = activeSessionId
          // takeover_prompt is not a terminal status for sessionEndReasonForStatus;
          // use status_other with the original status value.
          if (originalStatus === 'takeover_prompt') {
            endLifecycleV2Session('status_other', 'takeover_prompt')
          } else {
            const end = sessionEndReasonForStatus(originalStatus)
            endLifecycleV2Session(end.reason, end.status)
          }
          options.transport?.close()
          activeSessionId = undefined
          endedSessionId = ended
          ready = false
          releasedStream = false
          takenOverStream = false
          supersededNoticed = false
          purchaseInUseNoticed = false
        }
      }

      if (
        sessionId &&
        activeSessionId === sessionId &&
        input.chatSurfaceActive &&
        !ready
      ) {
        ready = true
        publishLifecycleV2({ type: 'session_ready' })
      }

      // A superseded status means another instance took over. Emit the blocker
      // on the ready stream; repeated observations are suppressed by the
      // authority (and so is a blocker a gate already published).
      if (status === 'superseded' && activeSessionId !== undefined && ready) {
        if (publishLifecycleV2({ type: 'session_taken_over' })) {
          supersededNoticed = true
        }
      } else if (status !== 'superseded' && supersededNoticed) {
        publishLifecycleV2({ type: 'admission_dismissed' })
        supersededNoticed = false
      }

      // The takeover prompt ("Your paid session is in use elsewhere") is on
      // screen. Emit purchase_in_use so consumers can see the prompt; repeated
      // observations of the same status are suppressed.
      if (
        status === 'takeover_prompt' &&
        activeSessionId !== undefined &&
        ready
      ) {
        if (publishLifecycleV2({ type: 'purchase_in_use' })) {
          purchaseInUseNoticed = true
        }
      } else if (
        status !== 'takeover_prompt' &&
        purchaseInUseNoticed &&
        activeSessionId !== undefined
      ) {
        publishLifecycleV2({ type: 'admission_dismissed' })
        purchaseInUseNoticed = false
      }

      // The modal was dismissed, retried, or replaced: end its stream.
      if (
        input.releasedSession !== true &&
        releasedStream &&
        activeSessionId !== undefined
      ) {
        const ended = activeSessionId
        endLifecycleV2Session('session_released')
        options.transport?.close()
        activeSessionId = undefined
        endedSessionId = ended
        ready = false
        releasedStream = false
        pendingStatusEnd = undefined
      }
    },

    end() {
      if (!activeSessionId) return
      endLifecycleV2Session('unmount')
      options.transport?.close()
      endedSessionId = activeSessionId
      activeSessionId = undefined
      ready = false
      releasedStream = false
      takenOverStream = false
      supersededNoticed = false
      purchaseInUseNoticed = false
      pendingStatusEnd = undefined
    },

    isActive() {
      return activeSessionId !== undefined
    },
  }
}
