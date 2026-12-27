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

export interface SessionFactsInput {
  sessionId: string | undefined
  status: string | undefined
  chatSurfaceActive: boolean
  cwd: string
  model?: string | null
}

export interface SessionFactsTransport {
  connect(sessionId: string): void
  close(): void
}

export interface SessionFactsWireOptions {
  sink?: LifecycleV2Listener
  now?: () => number
  /** Optional out-of-process transport (opt-in v2 socket transport). */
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

  const startStream = (sessionId: string, input: SessionFactsInput) => {
    startLifecycleV2Session(sessionId, { sink: options.sink, now: options.now })
    activeSessionId = sessionId
    endedSessionId = undefined
    ready = false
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
      const previousStatus = prevStatus
      prevStatus = status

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
        activeSessionId !== undefined
      ) {
        const ended = activeSessionId
        endLifecycleV2Session(`status: ${status}`)
        options.transport?.close()
        activeSessionId = undefined
        endedSessionId = ended
        ready = false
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
    },

    end() {
      if (!activeSessionId) return
      endLifecycleV2Session('unmount')
      options.transport?.close()
      endedSessionId = activeSessionId
      activeSessionId = undefined
      ready = false
    },

    isActive() {
      return activeSessionId !== undefined
    },
  }
}
