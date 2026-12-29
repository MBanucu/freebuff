/**
 * Lifecycle v2 NDJSON socket transport.
 *
 * Enabled by default when the CLI has a lifecycle socket; the CLI disables it
 * only with `FREEBUFF_LIFECYCLE_V2=0`. Each
 * connection writes the additive v1 hello (`supported_versions: [1, 2]`), then
 * the snapshot, then events from `snapshot.seq + 1` through
 * `connectLifecycleV2Transport`, which registers the listener and takes the
 * snapshot synchronously. A dropped socket disposes its subscription and
 * retries with capped backoff; every reconnect starts with a fresh snapshot so
 * no event is missed or duplicated.
 */

import { createConnection } from 'node:net'

import {
  connectLifecycleV2Transport,
  currentLifecycleV2Session,
} from './v2-session'

export interface TransportSocket {
  on(event: string, listener: (...args: unknown[]) => void): unknown
  write(data: string): unknown
  end(): unknown
  destroy(): unknown
}

export interface LifecycleV2SocketTransportOptions {
  socketPath: string
  /** Builds the hello line sent first on every connection. */
  hello?: () => Record<string, unknown>
  /** Test seam; defaults to a Unix-domain net.Socket. */
  createSocket?: (path: string) => TransportSocket
  /** Test seam for retry backoff base; defaults to 50 ms. */
  retryDelayMs?: number
}

export interface LifecycleV2SocketTransport {
  /** Attaches the transport to a session stream (closing any previous one). */
  connect(sessionId: string): void
  /** Stops retrying, detaches the listener, and ends the socket. */
  close(): void
}

const RETRY_MAX_MS = 5000

export function buildLifecycleV2Hello(): Record<string, unknown> {
  const paneId = process.env.FREEBUFF_LIFECYCLE_PANE_ID
  return {
    type: 'lifecycle_hello',
    version: 1,
    supported_versions: [1, 2],
    context: paneId ? { paneId } : {},
    pid: process.pid,
    cwd: process.cwd(),
  }
}

export function createLifecycleV2SocketTransport(
  options: LifecycleV2SocketTransportOptions,
): LifecycleV2SocketTransport {
  const baseDelay = options.retryDelayMs ?? 50
  let retryDelayMs = baseDelay
  let sessionId: string | null = null
  let socket: TransportSocket | null = null
  let subscription: (() => void) | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let clearPendingQueue: (() => void) | null = null

  const createSocket =
    options.createSocket ??
    ((path: string) => createConnection({ path }) as unknown as TransportSocket)
  const hello = options.hello ?? buildLifecycleV2Hello

  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const detach = () => {
    subscription?.()
    subscription = null
  }

  const scheduleRetry = () => {
    if (sessionId === null || retryTimer !== null) return
    const delay = retryDelayMs
    retryDelayMs = Math.min(retryDelayMs * 2, RETRY_MAX_MS)
    retryTimer = setTimeout(() => {
      retryTimer = null
      open()
    }, delay)
    const timeout = retryTimer as { unref?: () => void }
    timeout.unref?.()
  }

  const fail = (current: TransportSocket) => {
    if (socket !== current) return
    const wasCurrent = socket === current
    clearPendingQueue?.()
    detach()
    socket = null
    try {
      current.destroy()
    } catch {}
    if (wasCurrent) scheduleRetry()
  }

  const open = () => {
    if (sessionId === null || socket !== null) return
    clearRetry()
    const targetSessionId = sessionId
    let current: TransportSocket
    try {
      current = createSocket(options.socketPath)
    } catch {
      scheduleRetry()
      return
    }
    socket = current
    let connected = false
    const queue: string[] = []
    clearPendingQueue = () => {
      queue.length = 0
      clearPendingQueue = null
    }

    const writeLine = (line: string) => {
      if (socket !== current) return
      if (!connected) {
        queue.push(line)
        return
      }
      try {
        current.write(line)
      } catch {
        fail(current)
      }
    }

    current.on('connect', () => {
      if (socket !== current) return
      // Do not attach to a stream that already ended or switched sessions, and
      // stop retrying for this session instead of reconnecting to it forever.
      if (currentLifecycleV2Session()?.sessionId !== targetSessionId) {
        queue.length = 0
        clearRetry()
        sessionId = null
        detach()
        socket = null
        try {
          current.destroy()
        } catch {}
        return
      }
      connected = true
      retryDelayMs = baseDelay
      try {
        for (const line of queue) current.write(line)
        queue.length = 0
      } catch {
        fail(current)
      }
    })
    current.on('error', () => fail(current))
    current.on('close', () => {
      if (socket !== current) return
      queue.length = 0
      detach()
      socket = null
      scheduleRetry()
    })

    // Subscribe before the socket connect callback and queue writes until it
    // fires, so events published right after connect() follow the snapshot
    // instead of being missed.
    // Do not attach to a stream that already ended or switched sessions, and
    // stop retrying for this session instead of reconnecting to it forever.
    if (currentLifecycleV2Session()?.sessionId !== targetSessionId) {
      clearRetry()
      sessionId = null
      detach()
      socket = null
      try {
        current.destroy()
      } catch {}
      return
    }
    try {
      const connection = connectLifecycleV2Transport(
        targetSessionId,
        writeLine,
        { hello: hello() },
      )
      if (socket !== current) {
        connection.dispose()
        return
      }
      subscription = connection.dispose
    } catch {
      fail(current)
    }
  }

  return {
    connect(nextSessionId) {
      clearPendingQueue?.()
      detach()
      clearRetry()
      const previous = socket
      socket = null
      if (previous) {
        try {
          previous.end()
        } catch {
          try {
            previous.destroy()
          } catch {}
        }
      }
      retryDelayMs = baseDelay
      sessionId = nextSessionId
      open()
    },
    close() {
      sessionId = null
      clearPendingQueue?.()
      clearRetry()
      detach()
      const current = socket
      socket = null
      if (current) {
        try {
          current.end()
        } catch {
          try {
            current.destroy()
          } catch {}
        }
      }
    },
  }
}
