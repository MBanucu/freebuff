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

/**
 * Socket transport for external consumers.
 *
 * - Connects lazily on the first event; the handshake line is always the
 *   first line on the wire, followed by buffered events in seq order.
 * - Events emitted before the connection completes are buffered in order
 *   (bounded at SOCKET_BUFFER_CAP lines; beyond that, new lines drop).
 * - No reconnect: a failed connect or a dead consumer disables the sink
 *   for the rest of the process. This avoids reconnect storms and keeps a
 *   broken consumer off the TUI's critical path.
 * - Writes never block or throw into the caller.
 * - A final line (session_ended) is flushed best-effort, then the socket
 *   is ended.
 */
function createSocketSink(socketPath: string): NDJSONSink {
  let socket: Socket | null = null
  let connected = false
  let dead = false
  let endAfterFlush = false
  const buffer: string[] = []

  const flush = () => {
    if (!socket || !connected) return
    try {
      for (const line of buffer) socket.write(line)
      buffer.length = 0
      if (endAfterFlush) socket.end()
    } catch {
      dead = true
      buffer.length = 0
    }
  }

  const ensureConnected = () => {
    if (socket || dead) return
    try {
      socket = createConnection({ path: socketPath })
      socket.on('connect', () => {
        connected = true
        try {
          socket?.write(helloLine())
        } catch {
          dead = true
          return
        }
        flush()
      })
      socket.on('error', () => {
        dead = true
        connected = false
        buffer.length = 0
        socket?.destroy()
        socket = null
      })
      socket.on('close', () => {
        connected = false
        socket = null
        if (buffer.length > 0) dead = true
      })
    } catch {
      dead = true
    }
  }

  return {
    writeLine(line: string, opts?: { final?: boolean }) {
      if (dead) return
      const full = line.endsWith('\n') ? line : line + '\n'
      if (opts?.final) endAfterFlush = true
      ensureConnected()
      if (socket && connected && buffer.length === 0) {
        try {
          socket.write(full)
          if (endAfterFlush) socket.end()
          return
        } catch {
          dead = true
          return
        }
      }
      if (buffer.length < SOCKET_BUFFER_CAP) {
        buffer.push(full)
      }
      // Beyond the cap the line drops; the consumer is too slow or gone.
      flush()
    },
    close() {
      endAfterFlush = true
      flush()
      if (socket && !connected) {
        // Never connected: nothing to flush to; drop quietly.
        socket.destroy()
        socket = null
        dead = true
      }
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
  const socketVar = process.env.FREEBUFF_LIFECYCLE_SOCKET
  if (socketVar !== undefined && socketVar.length > 0) {
    return { kind: 'socket', path: socketVar }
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
