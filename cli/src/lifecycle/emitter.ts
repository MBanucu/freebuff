// Isolated, consumer-neutral lifecycle event emitter for the CLI.
//
// This module is intentionally independent of the message queue, the
// renderer's signal handlers, and any consumer. It implements the contract
// in ./events.ts (see docs/lifecycle-events.md): every event carries a
// monotonic seq starting at 1 and a millisecond ts.
//
// API: emit(draft), subscribe(callback) -> unsubscribe, close().
// External transport: when FREEBUFF_LIFECYCLE_SOCKET names a Unix socket
// path, events stream to it as NDJSON, preceded by one handshake line.
// FREEBUFF_LIFECYCLE_FD (numeric fd) keeps the plain NDJSON-to-fd sink.
// No-op: with no subscriber and no sink configured, emit does nothing at
// all (no seq allocation, no I/O, no timers).
// Dedup: turn_completed is emitted at most once per turnId.

import { writeSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'

import { serializeLifecycleEvent, type LifecycleEvent } from './events'
import { lifecycleSocketPath, lifecycleTransportMode } from './transport-mode'

type Draft<T> = T extends unknown ? Omit<T, 'seq' | 'ts'> : never
export type LifecycleEventDraft = Draft<LifecycleEvent>
export type LifecycleSubscriber = (event: LifecycleEvent) => void
export type LifecycleUnsubscribe = () => void

// -------- NDJSON sinks --------

interface NDJSONSink {
  writeLine(line: string, opts?: { final?: boolean }): void
  close(): void
}

function createFDSink(fd: number): NDJSONSink {
  return {
    writeLine(line: string) {
      try {
        const buf = Buffer.from(
          line.endsWith('\n') ? line : line + '\n',
          'utf-8',
        )
        writeSync(fd, buf, 0, buf.length, null)
      } catch {
        // Non-fatal: a broken sink behaves as no sink.
      }
    },
    close() {
      // The fd belongs to the caller; never close it here.
    },
  }
}

const SOCKET_BUFFER_CAP = 256
const SOCKET_RETRY_BASE_MS = 50
const SOCKET_RETRY_MAX_MS = 5000

function helloLine(): string {
  const paneId = process.env.FREEBUFF_LIFECYCLE_PANE_ID
  const hello: Record<string, unknown> = {
    type: 'lifecycle_hello',
    version: 1,
    context: paneId ? { paneId } : {},
    pid: process.pid,
    cwd: process.cwd(),
  }
  return `${JSON.stringify(hello)}\n`
}

interface PendingSocketLine {
  line: string
  final: boolean
}

/**
 * Socket transport for external consumers.
 *
 * - Connects lazily on the first event; the handshake line is always the
 *   first line on the wire, followed by buffered events in seq order.
 * - Events emitted before the connection completes are buffered in order
 *   (bounded at SOCKET_BUFFER_CAP lines; beyond that, new lines drop).
 * - A failed connection or a dropped consumer is retried with capped
 *   exponential backoff while events are pending, so a restarted consumer
 *   or a new chat session after `session_ended` gets a fresh handshake.
 * - Writes never block or throw into the caller.
 * - A final line (session_ended) is flushed best-effort, then that socket
 *   is ended. Later events start a new connection with a new handshake.
 */
function createSocketSink(socketPath: string): NDJSONSink {
  const pending: PendingSocketLine[] = []
  let socket: Socket | null = null
  let connected = false
  let closed = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryDelayMs = SOCKET_RETRY_BASE_MS

  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const detach = (current: Socket) => {
    if (socket === current) {
      socket = null
      connected = false
    }
  }

  const scheduleRetry = () => {
    if (closed || retryTimer !== null || pending.length === 0) return
    const delay = retryDelayMs
    retryDelayMs = Math.min(retryDelayMs * 2, SOCKET_RETRY_MAX_MS)
    retryTimer = setTimeout(() => {
      retryTimer = null
      ensureConnected()
    }, delay)
    const timeout = retryTimer as { unref?: () => void }
    timeout.unref?.()
  }

  const fail = (current: Socket) => {
    const wasCurrent = socket === current
    detach(current)
    try {
      current.destroy()
    } catch {}
    if (wasCurrent) scheduleRetry()
  }

  const flush = () => {
    const current = socket
    if (!current || !connected) return
    while (pending.length > 0) {
      const item = pending[0]
      try {
        current.write(item.line)
      } catch {
        fail(current)
        return
      }
      pending.shift()
      if (item.final) {
        detach(current)
        try {
          current.end()
        } catch {
          current.destroy()
        }
        if (pending.length > 0) ensureConnected()
        return
      }
    }
  }

  const ensureConnected = () => {
    if (closed || socket) return
    clearRetry()
    let current: Socket
    try {
      current = createConnection({ path: socketPath })
    } catch {
      scheduleRetry()
      return
    }
    socket = current
    connected = false
    current.on('connect', () => {
      if (socket !== current) {
        current.destroy()
        return
      }
      connected = true
      retryDelayMs = SOCKET_RETRY_BASE_MS
      try {
        current.write(helloLine())
      } catch {
        fail(current)
        return
      }
      flush()
    })
    current.on('error', () => fail(current))
    current.on('close', () => {
      if (socket !== current) return
      socket = null
      connected = false
      scheduleRetry()
    })
  }

  return {
    writeLine(line: string, opts?: { final?: boolean }) {
      if (closed) return
      const full = line.endsWith('\n') ? line : line + '\n'
      if (pending.length < SOCKET_BUFFER_CAP) {
        pending.push({ line: full, final: opts?.final === true })
      }
      if (socket && connected) {
        flush()
      } else if (!socket && retryTimer === null) {
        ensureConnected()
      }
    },
    close() {
      if (closed) return
      closed = true
      clearRetry()
      if (socket && connected) {
        flush()
        const current = socket
        if (current) {
          socket = null
          connected = false
          try {
            current.end()
          } catch {
            current.destroy()
          }
        }
      } else if (socket) {
        const current = socket
        socket = null
        connected = false
        current.destroy()
      }
      pending.length = 0
    },
  }
}

// -------- Emitter factory --------

export interface Emitter {
  emit(event: LifecycleEventDraft): void
  subscribe(sub: LifecycleSubscriber): LifecycleUnsubscribe
  close(): void
}

type SinkConfig = { kind: 'fd'; fd: number } | { kind: 'socket'; path: string }

function readSinkConfig(): SinkConfig | null {
  const socketPath = lifecycleSocketPath()
  // A lifecycle socket uses v2 by default; only those who explicitly opt out
  // keep the legacy v1 NDJSON socket sink.
  if (socketPath && lifecycleTransportMode() === 'v1') {
    return { kind: 'socket', path: socketPath }
  }
  const fdVar = process.env.FREEBUFF_LIFECYCLE_FD
  if (fdVar !== undefined) {
    const n = Number(fdVar)
    if (Number.isInteger(n) && n >= 0) {
      return { kind: 'fd', fd: n }
    }
  }
  return null
}

export function createEmitter(): Emitter {
  const sinkConfig = readSinkConfig()
  const sink: NDJSONSink | null = sinkConfig
    ? sinkConfig.kind === 'fd'
      ? createFDSink(sinkConfig.fd)
      : createSocketSink(sinkConfig.path)
    : null

  const subscribers: LifecycleSubscriber[] = []
  let seq = 0
  const turnCompletedSeen = new Set<string>()

  const hasListeners = () => subscribers.length > 0 || sink !== null

  return {
    emit(draft) {
      if (!hasListeners()) return

      if (draft.type === 'turn_completed') {
        if (turnCompletedSeen.has(draft.turnId)) return
        turnCompletedSeen.add(draft.turnId)
      }

      seq += 1
      const event = { seq, ts: Date.now(), ...draft } as LifecycleEvent

      for (const sub of subscribers) {
        try {
          sub(event)
        } catch {
          // Subscriber errors are non-fatal.
        }
      }

      if (sink) {
        try {
          sink.writeLine(serializeLifecycleEvent(event), {
            final: event.type === 'session_ended',
          })
        } catch {
          // Non-fatal.
        }
      }
    },

    subscribe(sub) {
      subscribers.push(sub)
      return () => {
        const i = subscribers.indexOf(sub)
        if (i !== -1) subscribers.splice(i, 1)
      }
    },

    close() {
      sink?.close()
    },
  }
}

// -------- Singleton for wiring (lazy, to avoid import-time side effects) --------

let singleton: Emitter | null = null
const getSingleton = (): Emitter => {
  if (!singleton) singleton = createEmitter()
  return singleton
}

export const emit = (event: LifecycleEventDraft): void => {
  getSingleton().emit(event)
}
export const subscribe = (sub: LifecycleSubscriber): LifecycleUnsubscribe =>
  getSingleton().subscribe(sub)
